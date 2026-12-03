// Side chats from the message box, after Orca's /side (native-chat-side-chat*): `/side <question>` (or `/btw`) forks the
// chat through its newest finished reply and asks the question in the fork, beside the chat. Picking /side in the `/`
// list turns it into a "Side chat" pill (a token with the id "cmd:side"); the box is cleared once the question is sent.
// Orca's words: "Ask a side question in a fork beside this chat", "Side chats take text only. Remove attachments, then
// send it again.", "Available when this reply finishes.", "Available after the first reply.".

import * as S from "./store.js";
import { clip } from "./ui.js";

export const SIDE_PICK = { desc: "Ask a side question in a fork beside this chat", hint: "<question>" };
const SIDE = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/;
/** { question } when the text is a /side or /btw command (the question may be empty), else null. */
export function parseSide(text) {
  const m = SIDE.exec(String(text ?? "").trim());
  return m ? { question: (m[1] ?? "").trim() } : null;
}
/** The pill a /side pick becomes. */
export const SIDE_TOKEN = { id: "cmd:side", text: "/side", label: "Side chat" };

/** Why a side chat can't start now (Orca's reasons), or null. */
export function sideBlocked(v, b) {
  if (!v.items.some((i) => i.kind === "text" && i.uuid)) return "Available after the first reply.";
  const st = S.statusOf(b, v.chat);
  return st === "working" || st === "starting" || st === "blocked" ? "Available when this reply finishes." : null;
}

/** Forks the shown chat at its newest reply and sends `question` in the fork. True when the command was taken. */
export function runSide(v, b, content, side, cx) {
  const text = content.tokens.some((t) => !["cmd", "bot"].includes(String(t.token.id).split(":")[0])) ? null : side.question;
  if (text == null) { v.note = "Side chats take text only. Remove attachments, then send it again."; cx.notify(); return true; }
  const why = sideBlocked(v, b);
  if (why) { v.note = why; cx.notify(); return true; }
  const at = [...v.items].reverse().find((i) => i.kind === "text" && i.uuid)?.uuid, from = v.chat;
  v.note = null;
  cx.spawn(async (cx) => {
    try {
      const id = await S.forkChat(b, from, at);
      await S.renameChat(b, id, text ? `Side: ${clip(text, 40)}` : "Side chat", Boolean(text));
      v.bots = await S.listBots();
      const now = v.bots.find((x) => x.slug === b.slug) ?? b;
      v.msg.set_value(""); v.cmp.atts = {}; v.cmp.last = "";
      v.selectChat(id, cx);
      if (text) {
        v.pending.push({ text, shown: text, base: 0, at: Date.now() }); v.toBottom = true;
        await S.send(now, text, id, { owner: true });
      }
    } catch (e) { v.note = `Couldn't start the side chat: ${e?.message ?? e}`; }
    cx.notify();
  });
  return true;
}
