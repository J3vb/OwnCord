import { describe, it, expect } from "vitest";
import {
  buildTextChatField,
  buildTrackedFields,
  collectChanges,
  followChannel,
} from "../../src/features/channels/editChannelFields";
import type { Channel } from "../../src/stores/channels.store";

function voice(textChat?: "on" | "off"): Channel {
  return {
    id: 2,
    name: "lounge",
    type: "voice",
    category: null,
    topic: "",
    position: 0,
    unreadCount: 0,
    mentionCount: 0,
    lastMessageId: null,
    slowMode: 0,
    nsfw: false,
    isPrivate: false,
    voiceMaxUsers: 0,
    voiceMaxVideo: 0,
    textChat,
  } as Channel;
}

function fieldsFor(ch: Channel) {
  const input = (value = ""): HTMLInputElement => {
    const el = document.createElement("input");
    el.value = value;
    return el;
  };
  const select = document.createElement("select");
  select.appendChild(new Option("", "0"));
  const slow = document.createElement("select");
  slow.appendChild(new Option("off", "0"));
  const chat = buildTextChatField(ch);
  const fields = buildTrackedFields({
    nameInput: input(ch.name),
    topicInput: input(),
    categorySelect: select,
    slowSelect: slow,
    nsfwInput: input(),
    maxUsersInput: null,
    maxVideoInput: null,
    textChatSelect: chat.select,
  });
  return { fields, chat: chat.select };
}

describe("edit channel: voice text chat", () => {
  it("opens on the channel's choice and sends only a change", () => {
    const { fields, chat } = fieldsFor(voice("off"));
    expect(chat.value).toBe("off");
    expect(collectChanges(fields).text_chat).toBeUndefined();
    chat.value = "";
    expect(collectChanges(fields).text_chat).toBe("");
  });

  it("follows another admin's change while untouched", () => {
    const { fields, chat } = fieldsFor(voice());
    expect(chat.value).toBe("");
    followChannel(fields, voice("on"));
    expect(chat.value).toBe("on");
    expect(collectChanges(fields).text_chat).toBeUndefined();
  });
});
