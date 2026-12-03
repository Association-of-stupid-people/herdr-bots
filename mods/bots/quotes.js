// Selection quotes, after Orca's selection-quotes (shared/native-chat/input/quotes/native-chat-quote-selection.ts and the
// "Add to chat" popover): select text in an agent's reply and an "Add to chat" button appears above the end of the
// selection; it puts the text into the message box as a Markdown quote ("> line", a blank line after), after what is
// already typed. Only agent reply prose can be quoted (Orca: data-native-chat-quote-source); the owner's own messages
// and tool rows can only be copied.
//
// The popup is the mod's role "quote" (dialogs.js): a click writes shared("bots.quote") = { text, n } and runs
// "bots.quoteadd"; the copy of the mod that shows the chat takes it (main.js command loop -> chatx.js).

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { openOverlay, closeOverlay, shared, setShared, run, props } from "herdr";
import { ic } from "./ui.js";

/** Orca formatNativeChatQuote: every line behind "> " (blank ones a bare ">"), then an empty line. */
export function formatQuote(text) {
  const lines = String(text ?? "").trim().split(/\r?\n/);
  return `${lines.map((line) => (line.trim() ? `> ${line}` : ">")).join("\n")}\n\n`;
}
/** Orca appendNativeChatQuote: the quote after the draft, as typing it would (nothing replaced or deduplicated). */
export function appendQuote(draft, quote) {
  const kept = String(draft ?? "").trimEnd();
  return kept === "" ? quote : `${kept}\n\n${quote}`;
}

/** A TextView's on_selection_change handler: keeps the selection on the chat's state and shows or hides the popover. */
export const selectionHandler = (v, quotable) => (sel, cx) => {
  const tx = v.tx;
  if (!tx) return;
  tx.sel = sel?.text ? { text: sel.text, quotable } : null;
  if (tx.quoteOverlay) { try { closeOverlay(tx.quoteOverlay); } catch {} tx.quoteOverlay = null; }
  if (sel?.text && quotable && sel.position && v.shown?.()) {
    const x = Math.max(8, Math.round(sel.position.x) - 60), y = Math.max(8, Math.round(sel.position.y) - 44);
    tx.quoteOverlay = openOverlay({ mod: "bots", props: { role: "quote", text: sel.text }, kind: "popup", at: { x, y }, width: 132, height: 38 });
  }
  cx.notify();
};

/** The popover's drawing: one "Add to chat" button with Orca's Quote icon. */
export function renderQuote(_v, t) {
  const text = props()?.text ?? "";
  return h_flex().id("bots-quote").size_full().px(4).items_center().bg(t.popover).text_color(t.foreground)
    .child(h_flex().id("quote-add").h(28).px(8).gap(6).items_center().rounded(6).cursor_pointer().text_size(12.5).hover((s) => s.bg(t.hover))
      .on_click(() => { setShared("bots.quote", { text, n: Date.now() }); closeOverlay(props()?.overlay); run("bots.quoteadd"); })
      .child(ic("quote", 14, t.muted)).child(div().child("Add to chat")));
}

/** The shared quote, once: null when this one was already taken. */
let taken = 0;
export function takeQuote() {
  const q = shared("bots.quote");
  if (!q?.text || q.n <= taken) return null;
  taken = q.n;
  return q.text;
}
