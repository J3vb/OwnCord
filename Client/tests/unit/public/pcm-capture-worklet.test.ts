// The voice-message recorder's fallback capture worklet: it gathers the
// 128-sample render quanta into 2048-sample blocks for the main thread, and a
// flush hands over the partial block before saying it is done.
import { describe, expect, it } from "vitest";
import { useFakeWorkletHost } from "../../helpers/workletHost";

type Processor = {
  port: { onmessage: (event: { data: unknown }) => void };
  process(inputs: Float32Array[][]): boolean;
};

const QUANTUM = 128;
const BLOCK = 2048;

describe("pcm capture worklet", () => {
  let ctor: (new () => Processor) | null = null;
  let posted: unknown[] = [];

  useFakeWorkletHost<Processor>(
    (name, registered) => {
      if (name === "pcm-capture") ctor = registered;
    },
    () => {
      posted = [];
      return (message: unknown) => posted.push(message);
    },
  );

  async function load(): Promise<Processor> {
    // @ts-expect-error — worklet script has no module exports
    await import("../../../public/pcm-capture-worklet.js");
    if (ctor === null) throw new Error("pcm-capture was not registered");
    return new ctor();
  }

  /** One render quantum whose samples count up from `start`. */
  function quantum(start: number, length = QUANTUM): Float32Array[][] {
    return [[Float32Array.from({ length }, (_, i) => start + i)]];
  }

  it("posts one independent 2048-sample block every sixteen quanta", async () => {
    const processor = await load();
    for (let frame = 0; frame < 15; frame++) {
      expect(processor.process(quantum(frame * QUANTUM))).toBe(true);
    }
    expect(posted).toEqual([]);

    processor.process(quantum(15 * QUANTUM));
    expect(posted).toHaveLength(1);
    const block = posted[0] as Float32Array;
    expect(block).toBeInstanceOf(Float32Array);
    expect(block).toHaveLength(BLOCK);
    expect(block[0]).toBe(0);
    expect(block[BLOCK - 1]).toBe(BLOCK - 1);
    const copy = Float32Array.from(block);

    processor.process(quantum(-1000));
    expect(posted).toHaveLength(1);
    expect(block).toEqual(copy);
  });

  it("flushes the partial block before saying it is done, and only the reply when empty", async () => {
    const processor = await load();
    processor.process(quantum(0));
    processor.process(quantum(QUANTUM));
    processor.process(quantum(2 * QUANTUM, 44));

    processor.port.onmessage({ data: { type: "flush" } });
    expect(posted).toHaveLength(2);
    const partial = posted[0] as Float32Array;
    expect(partial).toHaveLength(300);
    expect(partial[299]).toBe(299);
    expect(posted[1]).toEqual({ type: "flushed" });

    processor.port.onmessage({ data: { type: "flush" } });
    expect(posted.slice(2)).toEqual([{ type: "flushed" }]);
  });

  it("ignores a quantum with no input or no channel", async () => {
    const processor = await load();
    expect(processor.process([])).toBe(true);
    expect(processor.process([[]])).toBe(true);
    processor.port.onmessage({ data: { type: "flush" } });
    expect(posted).toEqual([{ type: "flushed" }]);
  });
});
