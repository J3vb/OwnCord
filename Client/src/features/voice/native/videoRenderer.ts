// Remote video on Linux: one native track's decoded frames, read from the
// session's loopback frame socket (`src-tauri/src/native_voice/video.rs`)
// and drawn with a WebGL2 I420->RGB shader. Frames never cross Tauri IPC,
// whose JSON path cannot carry 720p at a usable rate on WebKitGTK.
//
// Each message is acknowledged (an empty message) once drawn, and the socket
// sends the next frame only after that ack, so a slow renderer skips to the
// latest frame instead of queueing them.
//
// The canvas itself is the picture: it is registered as the surface of a
// `MediaStreamTrack` (`lib/voice/videoSurface.ts`), and every <video> given that
// track shows the canvas in its place. The track keeps the video grid and
// track lifecycle consuming MediaStreams exactly as they do for browser
// LiveKit tracks, but carries no frames (`captureStream(0)`): on some
// WebKitGTK GPU stacks a captured canvas reaches a <video> as its first frames
// only, and remote video froze on them.
//
// Lifecycle: the owner (`NativeRoom`) disposes it when the track is
// unsubscribed or the room disconnects; dispose closes the socket, stops the
// track, takes the canvas down and releases the GL context. The frame server
// also closes every socket when the native session ends.
import { createLogger } from "../../../lib/logger";
import { registerVideoSurface, SURFACE_RESIZE_EVENT } from "../../../lib/voice/videoSurface";
import { nativeCounters } from "./counters";

const log = createLogger("nativeVideo");

/** How long to wait before reopening a dropped loopback frame socket. */
const RECONNECT_DELAY_MS = 1000;

// i18n-exempt: WebGL/GLSL vertex shader source, not display text
const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// BT.601 / BT.709 YUV->RGB conversion supporting both limited (16..235) and full (0..255) range.
// u_colorSpace: 0 = BT.601 limited, 1 = BT.709 limited, 2 = BT.601 full, 3 = BT.709 full.
// i18n-exempt: WebGL/GLSL fragment shader source, not display text
const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 uv;
uniform sampler2D y, u, v;
uniform int u_colorSpace;
out vec4 color;
void main() {
  float rawY = texture(y, uv).r;
  float U = texture(u, uv).r - 0.5;
  float V = texture(v, uv).r - 0.5;
  bool is709 = (u_colorSpace == 1 || u_colorSpace == 3);
  bool isFull = (u_colorSpace >= 2);
  float Y = isFull ? rawY : 1.1643835 * (rawY - 0.0627451);
  if (is709) {
    float r = Y + (isFull ? 1.5748 : 1.792741) * V;
    float g = Y - (isFull ? 0.187324 : 0.2132486) * U - (isFull ? 0.468124 : 0.5329093) * V;
    float b = Y + (isFull ? 1.8556 : 2.1124018) * U;
    color = vec4(r, g, b, 1.0);
  } else {
    float r = Y + (isFull ? 1.402 : 1.5960268) * V;
    float g = Y - (isFull ? 0.344136 : 0.3917623) * U - (isFull ? 0.714136 : 0.8129676) * V;
    float b = Y + (isFull ? 1.772 : 2.0172321) * U;
    color = vec4(r, g, b, 1.0);
  }
}`;

export type ColorMatrix = "bt601" | "bt709";
export type ColorRange = "limited" | "full";

export const COLOR_MATRIX_BT601 = 1;
export const COLOR_MATRIX_BT709 = 2;
export const COLOR_RANGE_LIMITED = 1;
export const COLOR_RANGE_FULL = 2;

export interface I420Frame {
  width: number;
  height: number;
  matrix: ColorMatrix;
  range: ColorRange;
  y: Uint8Array;
  u: Uint8Array;
  v: Uint8Array;
}

/** Split one frame-socket message: 12-byte header (`width` u32 LE, `height` u32 LE,
 *  `matrix` u8, `range` u8, 2 reserved bytes) or legacy 8-byte header (`width`, `height`),
 *  followed by the Y, U and V planes tightly packed. Null when malformed. */
export function parseI420(data: ArrayBuffer): I420Frame | null {
  if (data.byteLength < 8) return null;
  const header = new DataView(data, 0, Math.min(data.byteLength, 12));
  const width = header.getUint32(0, true);
  const height = header.getUint32(4, true);
  const cw = Math.ceil(width / 2);
  const ch = Math.ceil(height / 2);
  const ySize = width * height;
  const cSize = cw * ch;
  const payloadSize = ySize + 2 * cSize;
  if (width === 0 || height === 0) return null;
  let offset: number;
  let matrix: ColorMatrix = width >= 1280 || height >= 720 ? "bt709" : "bt601";
  let range: ColorRange = "limited";
  if (data.byteLength === 12 + payloadSize) {
    offset = 12;
    const rawMatrix = header.getUint8(8);
    const rawRange = header.getUint8(9);
    if (rawMatrix === COLOR_MATRIX_BT601) matrix = "bt601";
    else if (rawMatrix === COLOR_MATRIX_BT709) matrix = "bt709";
    if (rawRange === COLOR_RANGE_FULL) range = "full";
    else if (rawRange === COLOR_RANGE_LIMITED) range = "limited";
  } else if (data.byteLength === 8 + payloadSize) {
    offset = 8;
  } else {
    return null;
  }
  return {
    width,
    height,
    matrix,
    range,
    y: new Uint8Array(data, offset, ySize),
    u: new Uint8Array(data, offset + ySize, cSize),
    v: new Uint8Array(data, offset + ySize + cSize, cSize),
  };
}

function colorSpaceCode(matrix: ColorMatrix, range: ColorRange): number {
  const m = matrix === "bt709" ? 1 : 0;
  const r = range === "full" ? 2 : 0;
  return m + r;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    // i18n-exempt: internal WebGL guard, never rendered
    throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile failed");
  return shader;
}

interface GlState {
  textures: WebGLTexture[];
  colorSpaceLoc: WebGLUniformLocation | null;
}

/** Program plus three single-channel textures bound to units 0-2. */
function setup(gl: WebGL2RenderingContext): GlState {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    // i18n-exempt: internal WebGL guard, never rendered
    throw new Error(gl.getProgramInfoLog(program) ?? "program link failed");
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const textures = ["y", "u", "v"].map((name, unit) => {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
    return texture;
  });
  const colorSpaceLoc = gl.getUniformLocation(program, "u_colorSpace");
  gl.uniform1i(colorSpaceLoc, 0);
  return { textures, colorSpaceLoc };
}

export class NativeVideoRenderer {
  readonly mediaStreamTrack: MediaStreamTrack;
  /** The picture, shown by any <video> given `mediaStreamTrack`. */
  readonly canvas = document.createElement("canvas");
  private readonly gl: WebGL2RenderingContext | null;
  private glState: GlState | null = null;
  private texDims: Array<[number, number]> = [
    [0, 0],
    [0, 0],
    [0, 0],
  ];
  private lastColorSpace = 0;
  private hasFrame = false;
  private socket: WebSocket;
  private disposed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /** `url`: the frame socket's `/remote/<sid>` route for one track.
   *  `onClosed`: called instead of reopening when the host closes the socket
   *  (the settings camera preview, which picks its next source itself). */
  constructor(
    private readonly url: string,
    private readonly onClosed?: () => void,
  ) {
    // No picture until the first frame: 0x0, not the default 300x150.
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false });
    this.setup();
    // The canvas moves between documents with its tile (the pop-out window):
    // should WebKit drop the context there, take it back and set it up again.
    this.canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    this.canvas.addEventListener("webglcontextrestored", () => this.setup());
    this.canvas.className = "video-surface";
    this.mediaStreamTrack = this.canvas.captureStream(0).getVideoTracks()[0]!;
    registerVideoSurface(this.mediaStreamTrack, this.canvas, () => this.redraw());
    this.socket = this.openSocket();
    nativeCounters.videoRenderers++;
  }

  private setup(): void {
    try {
      // i18n-exempt: internal WebGL guard, never rendered
      if (this.gl === null) throw new Error("WebGL2 unavailable");
      this.glState = setup(this.gl);
      this.texDims = [
        [0, 0],
        [0, 0],
        [0, 0],
      ];
      this.lastColorSpace = 0;
      this.hasFrame = false;
    } catch (err) {
      // The tile stays black; everything else (audio, the call) carries on.
      log.error("native video renderer setup failed", err);
    }
  }

  private openSocket(): WebSocket {
    const socket = new WebSocket(this.url);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (e: MessageEvent<ArrayBuffer>) => {
      if (this.disposed) return;
      this.draw(e.data);
      // Only ack while open; a frame arriving as the socket closes would
      // otherwise throw.
      if (socket.readyState === WebSocket.OPEN) socket.send(new ArrayBuffer(0));
    });
    // A dropped loopback socket (the host restarted) used to freeze the tile
    // for the rest of the call; reopen it (voice #13).
    socket.addEventListener("close", () => {
      if (this.onClosed === undefined) this.scheduleReconnect();
      else if (!this.disposed) this.onClosed();
    });
    return socket;
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed) return;
      this.socket = this.openSocket();
    }, RECONNECT_DELAY_MS);
  }

  /** Re-draw the last uploaded GPU plane textures onto the drawing buffer
   *  on demand (for minimap snapshots of static frames without enabling
   *  `preserveDrawingBuffer: true`). */
  redraw(): void {
    const gl = this.gl;
    if (this.disposed || !this.hasFrame || gl === null || this.canvas.width === 0) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private draw(data: ArrayBuffer): void {
    const frame = parseI420(data);
    const gl = this.gl;
    if (frame === null || gl === null) return;
    if (this.canvas.width !== frame.width || this.canvas.height !== frame.height) {
      this.canvas.width = frame.width;
      this.canvas.height = frame.height;
      this.canvas.dispatchEvent(new Event(SURFACE_RESIZE_EVENT, { bubbles: true }));
    }
    const cs = colorSpaceCode(frame.matrix, frame.range);
    if (this.glState !== null && cs !== this.lastColorSpace) {
      gl.uniform1i(this.glState.colorSpaceLoc, cs);
      this.lastColorSpace = cs;
    }
    const cw = Math.ceil(frame.width / 2);
    const ch = Math.ceil(frame.height / 2);
    const planes: Array<[Uint8Array, number, number]> = [
      [frame.y, frame.width, frame.height],
      [frame.u, cw, ch],
      [frame.v, cw, ch],
    ];
    planes.forEach(([plane, w, h], unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      const prev = this.texDims[unit]!;
      if (prev[0] === w && prev[1] === h && typeof gl.texSubImage2D === "function") {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, plane);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, plane);
        this.texDims[unit] = [w, h];
      }
    });
    gl.viewport(0, 0, frame.width, frame.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.hasFrame = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hasFrame = false;
    nativeCounters.videoRenderers--;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket.close();
    this.mediaStreamTrack.stop();
    this.canvas.remove();
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
