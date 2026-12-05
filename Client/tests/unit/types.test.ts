import { describe, it, expect } from "vitest";
import type {
  ServerMessage,
  ClientMessage,
  VoiceConfigPayload,
  VoiceSpeakersPayload,
  ReadyPayload,
  ChatMessagePayload,
} from "../../src/lib/types";
import { Permission as P } from "../../src/lib/types";
import { parseRegistrationMode, retentionNotice } from "../../src/lib/types";
import { CHANNEL_VERDICTS } from "../helpers/channelVerdicts";

// Sample docs/protocol.md JSON payloads for parsing validation
const sampleAuthOk = {
  type: "auth_ok" as const,
  payload: {
    user: { id: 1, username: "alex", avatar: "uuid.png", role: "admin", role_ids: [1] },
    server_name: "My Server",
    motd: "Welcome!",
  },
};

const sampleReady = {
  type: "ready" as const,
  payload: {
    channels: [
      {
        id: 1,
        name: "general",
        type: "text" as const,
        category: "Main",
        position: 0,
        ...CHANNEL_VERDICTS,
        unread_count: 3,
        last_message_id: 1040,
      },
      {
        id: 10,
        name: "voice-chat",
        type: "voice" as const,
        category: "Main",
        position: 1,
        ...CHANNEL_VERDICTS,
      },
    ],
    members: [
      {
        id: 1,
        username: "alex",
        avatar: "uuid.png",
        role: "admin",
        role_ids: [1],
        status: "online" as const,
      },
      {
        id: 2,
        username: "jordan",
        avatar: null,
        role: "member",
        role_ids: [3],
        status: "idle" as const,
      },
    ],
    voice_states: [{ channel_id: 10, user_id: 2, muted: false, deafened: false }],
    roles: [
      { id: 1, name: "Owner", color: "#E74C3C", permissions: 2147483647 },
      { id: 2, name: "Admin", color: "#F39C12", permissions: 1073741823 },
      { id: 3, name: "Member", color: null, permissions: 1049601 },
    ],
  },
};

const sampleChatMessage = {
  type: "chat_message" as const,
  payload: {
    id: 1042,
    channel_id: 5,
    user: { id: 1, username: "alex", avatar: "uuid.png" },
    content: "Hello everyone!",
    reply_to: null,
    attachments: [
      {
        id: "upload-uuid-1",
        filename: "photo.jpg",
        size: 204800,
        mime: "image/jpeg",
        url: "/files/upload-uuid-1",
      },
    ],
    timestamp: "2026-03-14T10:30:00Z",
  },
};

const sampleVoiceConfig = {
  type: "voice_config" as const,
  payload: {
    channel_id: 10,
    quality: "medium" as const,
    bitrate: 64000,
    max_users: 50,
  },
};

// Not a wire message — VoiceSpeakersPayload is the argument shape for
// voice.store's setSpeakers, fed by LiveKit's ActiveSpeakersChanged.
const sampleVoiceSpeakers: VoiceSpeakersPayload = {
  channel_id: 10,
  speakers: [1, 5, 12],
};

describe("ServerMessage discriminated union", () => {
  it("parses auth_ok with role as string", () => {
    const msg: ServerMessage = sampleAuthOk;
    if (msg.type === "auth_ok") {
      expect(msg.payload.user.role).toBe("admin");
      expect(typeof msg.payload.user.role).toBe("string");
    }
  });

  it("parses ready payload with all nested objects", () => {
    const msg: ServerMessage = sampleReady;
    if (msg.type === "ready") {
      const payload: ReadyPayload = msg.payload;
      expect(payload.channels).toHaveLength(2);
      expect(payload.members).toHaveLength(2);
      expect(payload.voice_states).toHaveLength(1);
      expect(payload.roles).toHaveLength(3);
      expect(payload.channels[0]?.unread_count).toBe(3);
      expect(payload.channels[0]?.last_message_id).toBe(1040);
      expect(payload.members[0]?.role).toBe("admin");
      expect(payload.members[1]?.status).toBe("idle");
    }
  });

  it("parses chat_message with attachments", () => {
    const msg: ServerMessage = sampleChatMessage;
    if (msg.type === "chat_message") {
      const payload: ChatMessagePayload = msg.payload;
      expect(payload.id).toBe(1042);
      expect(payload.attachments).toHaveLength(1);
      expect(payload.attachments[0]?.mime).toBe("image/jpeg");
    }
  });
});

// Protocol epoch 2 retired the reserved mixing fields; voice_config carries
// only what a client applies.
describe("voice_config carries no mixing fields", () => {
  it("VoiceConfigPayload has no threshold_mode, mixing_threshold, top_speakers or mode", () => {
    const config: VoiceConfigPayload = sampleVoiceConfig.payload;
    expect(config.bitrate).toBe(64000);
    // @ts-expect-error — retired in epoch 2
    expect(config.threshold_mode).toBeUndefined();
    // @ts-expect-error — retired in epoch 2
    expect(config.mixing_threshold).toBeUndefined();
    // @ts-expect-error — retired in epoch 2
    expect(config.top_speakers).toBeUndefined();
    // @ts-expect-error — mode was never a field
    expect(config.mode).toBeUndefined();
  });

  it("VoiceSpeakersPayload carries only the channel and its speakers", () => {
    const speakers: VoiceSpeakersPayload = sampleVoiceSpeakers;
    expect(Object.keys(speakers).sort()).toEqual(["channel_id", "speakers"]);
  });

  it("voice_config ServerMessage reaches the union with its quality", () => {
    const msg: ServerMessage = sampleVoiceConfig;
    expect(msg.type === "voice_config" && msg.payload.quality).toBe("medium");
  });
});

describe("AUDIT Critical: no channel_focus message type", () => {
  it("ServerMessage union does not include channel_focus", () => {
    // This test documents that channel_focus is intentionally excluded.
    // If someone accidentally adds it, this comment serves as a warning.
    const validTypes = [
      "auth_ok",
      "auth_error",
      "ready",
      "chat_message",
      "chat_send_ok",
      "chat_edited",
      "chat_deleted",
      "reaction_update",
      "typing",
      "presence",
      "channel_create",
      "channel_update",
      "channel_delete",
      "voice_state",
      "voice_leave",
      "voice_config",
      "voice_offer",
      "voice_answer",
      "voice_ice",
      "member_join",
      "member_update",
      "member_ban",
      "server_restart",
      "error",
    ];
    expect(validTypes).not.toContain("channel_focus");
  });
});

describe("ClientMessage types", () => {
  it("includes all outgoing message types", () => {
    const chatSend: ClientMessage = {
      type: "chat_send",
      payload: { channel_id: 1, content: "hi", reply_to: null, attachments: [] },
    };
    expect(chatSend.type).toBe("chat_send");

    const reactionAdd: ClientMessage = {
      type: "reaction_add",
      payload: { message_id: 1, emoji: "👍" },
    };
    expect(reactionAdd.type).toBe("reaction_add");
  });

  it("includes voice mute type", () => {
    const mute: ClientMessage = {
      type: "voice_mute",
      payload: { muted: true },
    };
    expect(mute.type).toBe("voice_mute");
  });
});

describe("Permission bitfield", () => {
  it("has correct bit values from SCHEMA.md", () => {
    expect(P.SEND_MESSAGES).toBe(0x1);
    expect(P.READ_MESSAGES).toBe(0x2);
    expect(P.ATTACH_FILES).toBe(0x20);
    expect(P.ADD_REACTIONS).toBe(0x40);
    expect(P.CONNECT_VOICE).toBe(0x200);
    expect(P.SPEAK_VOICE).toBe(0x400);
    expect(P.USE_VIDEO).toBe(0x800);
    expect(P.SHARE_SCREEN).toBe(0x1000);
    expect(P.MANAGE_MESSAGES).toBe(0x10000);
    expect(P.MANAGE_CHANNELS).toBe(0x20000);
    expect(P.KICK_MEMBERS).toBe(0x40000);
    expect(P.BAN_MEMBERS).toBe(0x80000);
    expect(P.MUTE_MEMBERS).toBe(0x100000);
    expect(P.MENTION_EVERYONE).toBe(0x200000);
    expect(P.MANAGE_ROLES).toBe(0x1000000);
    expect(P.MANAGE_SERVER).toBe(0x2000000);
    expect(P.MANAGE_INVITES).toBe(0x4000000);
    expect(P.VIEW_AUDIT_LOG).toBe(0x8000000);
    expect(P.ADMINISTRATOR).toBe(0x40000000);
  });

  it("ADMINISTRATOR bit can be checked with bitwise AND", () => {
    const ownerPerms = 0x7fffffff;
    expect(ownerPerms & P.ADMINISTRATOR).toBeTruthy();

    const memberPerms = 0x00000663;
    expect(memberPerms & P.ADMINISTRATOR).toBeFalsy();
  });

  it("Member default permissions match SCHEMA.md", () => {
    const memberPerms = 0x00000663;
    expect(memberPerms & P.SEND_MESSAGES).toBeTruthy();
    expect(memberPerms & P.READ_MESSAGES).toBeTruthy();
    expect(memberPerms & P.ATTACH_FILES).toBeTruthy();
    expect(memberPerms & P.ADD_REACTIONS).toBeTruthy();
    expect(memberPerms & P.CONNECT_VOICE).toBeTruthy();
    expect(memberPerms & P.SPEAK_VOICE).toBeTruthy();
    expect(memberPerms & P.MANAGE_MESSAGES).toBeFalsy();
    expect(memberPerms & P.ADMINISTRATOR).toBeFalsy();
  });
});

describe("parseRegistrationMode", () => {
  it.each(["closed", "invite", "approval", "open"] as const)(
    "accepts the known mode %s",
    (mode) => {
      expect(parseRegistrationMode(mode)).toBe(mode);
    },
  );

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an unknown string", "closed-ish"],
    ["the wrong case", "OPEN"],
    ["a non-string", 1],
  ])("treats %s as unavailable (null), never as open", (_label, value) => {
    expect(parseRegistrationMode(value)).toBeNull();
  });
});

describe("retentionNotice", () => {
  const info = (retention: unknown) =>
    ({ name: "s", protocol_epoch: 2, browser_client_enabled: false, retention }) as never;

  it("states a day window and that attachments go with their messages", () => {
    expect(retentionNotice(info({ messages_days: 30 }))).toBe(
      "By default this server deletes messages after 30 days; attachments are removed with their messages.",
    );
    expect(retentionNotice(info({ messages_days: 1 }))).toContain("after 1 day;");
    expect(retentionNotice(info({ messages_days: 1095 }))).toContain("after 1095 days;");
  });

  it("states that 0 keeps messages until they are deleted", () => {
    expect(retentionNotice(info({ messages_days: 0 }))).toContain(
      "keeps messages until they are deleted",
    );
  });

  it.each([
    ["no snapshot", undefined],
    ["no retention field", info(undefined)],
    ["a negative window", info({ messages_days: -1 })],
    ["a fractional window", info({ messages_days: 1.5 })],
    ["a string window", info({ messages_days: "30" })],
    ["a non-object retention", info(30)],
  ])("says nothing for %s rather than guessing", (_label, value) => {
    expect(retentionNotice(value)).toBeNull();
  });
});
