// The messages waiting their turn, in a strip above the composer: change one, drop it, send it now,
// put them in another order, or go on after a Stop. Drawn from queue.js's `list`.

import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, ScrollHandle } from "gpui-base";
import * as K from "./kit.js";
import { tooOld } from "./queue.js";
import { spinner } from "./ui.js";
import { small } from "./chatparts.js";

// The header's height and a row's, roughly.
const HEAD = 34, ROW = 40;

// A second press on the same spot after a removal is the hand's, not the next row's.
const AGAIN = 600;

/**
 * What a view keeps for its strip. Make it in init(). `save(cx)` is set by `queueStrip`. `editing`:
 * the message being changed, { id, chat, on, was }.
 */
export function queueState(cx) {
  const input = TextareaState.new({ placeholder: "The message", value: "" });
  input.set_auto_grow(1, 6);
  const state = { input, editing: null, saving: false, removed: -AGAIN, open: false, error: "", focused: false, save: null, scroll: ScrollHandle.new(), typed: 0 };
  // What is typed is kept a moment after the last letter.
  input.on("change", (_e, cx) => {
    const mine = state.editing, seq = ++state.typed;
    if (!mine) return;
    cx.timer.after(400, (cx) => {
      if (state.editing !== mine || seq !== state.typed) return;
      const text = input.value();
      cx.spawn(async () => { try { await mine.on.typed?.(mine.id, text); } catch {} });
    });
  });
  input.on("submit", (e, cx) => { if (!e?.shift) state.save?.(cx); });
  input.on("focus", (_e, cx) => { state.focused = true; cx.notify(); });
  input.on("blur", (_e, cx) => { state.focused = false; cx.notify(); });
  return state;
}

// Why a press did nothing, when nothing came with it (queue.js). "unsure": its row says it.
const WHY = {
  held: "It is being changed.", sending: "Another message is on its way: try this one again in a moment.", gone: "That chat is gone.",
  blocked: "It is asking something: answer that first.", failed: "It wasn't sent: see the message.", empty: "That message is on its way, or gone.",
};

// One thing done to the queue: what fails is said in the strip. The view then reads the queue again.
function act(state, on, cx, work, then) {
  state.error = "";
  cx.spawn(async (cx) => {
    let ok = false;
    try {
      const done = await work();
      ok = done !== false && !done?.why;
      if (!ok && done?.why !== "unsure") state.error = String(done?.error?.message ?? WHY[done?.why] ?? WHY.empty);
    } catch (e) { state.error = String(e?.message ?? e); }
    await then?.(ok, cx);
    await on.changed?.(cx);
    cx.notify();
  });
}

// The words typed over a message go back to their chat's box when they can't go into the queue.
const changedWords = (state) => {
  const text = state.input.value().replace(/\s+$/, "");
  return text && text !== state.editing.was ? text : "";
};
// Puts the editor away: the message goes on waiting its turn.
function close(state, cx) {
  const { id, on } = state.editing;
  state.editing = null;
  cx.spawn(async (cx) => { try { await on.hold?.(id, false); await on.changed?.(cx); } catch {} cx.notify(); });
  cx.notify();
}
function edit(state, item, on, cx) {
  if (state.editing) { // one editor: what was typed in the other is not dropped
    const text = changedWords(state);
    if (text) state.editing.on.keep?.(text, cx);
    close(state, cx);
  }
  const mine = (state.editing = { id: item.id, chat: on.chat, on, was: item.text });
  state.saving = false;
  state.input.set_value(item.typed ?? item.text);
  state.input.focus();
  // Held while it is changed, so that it doesn't go out from under the words.
  act(state, on, cx, async () => on.hold?.(item.id, true), (ok) => { if (!ok && state.editing === mine) state.editing = null; });
  cx.notify();
}

// The editor: in its message's row, or by itself once that message has gone.
function editor(t, state, gone) {
  const id = `queued-${state.editing.id}`, mine = state.editing;
  const save = (cx) => {
    if (gone || state.saving) return;
    const typed = state.input.value();
    state.saving = true;
    act(state, mine.on, cx, () => mine.on.edit(mine.id, typed.replace(/\s+$/, "")), (ok) => {
      state.saving = false;
      // Shut only when the words are in the queue: what failed, or was typed since, stays here.
      if (ok && state.editing === mine && state.input.value() === typed) state.editing = null;
    });
    cx.notify();
  };
  state.save = save;
  const button = (key, label, work, kind = "ghost", opts = {}) => K.button(`${id}-${key}`, label, t, work, { size: "sm", kind, ...opts });
  return v_flex().id(id).w_full().min_w(0).flex_none().gap(K.SPACE.xs).py(K.SPACE.xs)
    .when(gone, (x) => x.child(small(t, "That message has left the queue. Your words are still here.", K.tones(t).warn)))
    .child(K.textField(`${id}-field`, state.input, t, { area: true, focused: state.focused, label: "Change the message" }))
    .child(h_flex().w_full().justify_end().gap(K.SPACE.sm).children(gone
      ? [button("discard", "Discard", (cx) => { state.editing = null; cx.notify(); }),
        mine.on.keep ? button("keep", "Put in the message box", (cx) => { const text = state.input.value(); state.editing = null; mine.on.keep(text, cx); cx.notify(); }, "primary") : null].filter(Boolean)
      : [button("cancel", "Cancel", (cx) => close(state, cx)), button("save", "Save", save, "primary", { loading: state.saving })]));
}

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 300);

function row(t, item, n, count, state, on) {
  const tone = K.tones(t), id = `queued-${item.id}`;
  if (state.editing?.id === item.id) return editor(t, state, false);
  const sending = item.state === "sending", doubt = item.state === "unsure" || item.state === "failed", old = tooOld(item);
  const note = sending ? "Sending…" : item.typed !== undefined ? `You were changing this: ${oneLine(item.typed)}. It waits until you save or cancel.` : item.state === "unsure" ? "It may have been sent already. It won't be sent again by itself."
    : item.state === "failed" ? `Not sent: ${oneLine(item.error) || "something went wrong"}`
    : old ? "It has waited for more than a day, so it isn't sent by itself." : undefined;
  const button = (key, icon, label, work, opts = {}) => K.iconButton(`${id}-${key}`, icon, label, t, (cx) => work(cx), opts);
  const line = K.listRow(id, t, {
    title: oneLine(item.text), tip: String(item.text).slice(0, 600),
    leading: sending ? spinner(K.ICON.sm, t.working) : undefined,
    trailing: sending ? [] : [
      !doubt ? button("up", "arrow-up", "Move up", (cx) => act(state, on, cx, () => on.move(item.id, n - 1)), { disabled: n === 0 }) : null,
      !doubt ? button("down", "arrow-down", "Move down", (cx) => act(state, on, cx, () => on.move(item.id, n + 1)), { disabled: n === count - 1 }) : null,
      button("edit", "pencil", "Edit", (cx) => edit(state, item, on, cx)),
      // It goes back to waiting its turn; it isn't sent by this press.
      doubt ? K.button(`${id}-again`, "Queue again", t, (cx) => act(state, on, cx, () => on.resend(item.id)), { size: "sm" })
        : old ? K.button(`${id}-send`, "Send", t, (cx) => act(state, on, cx, () => on.sendNow(item.id)), { size: "sm", disabled: item.typed !== undefined })
          : button("now", "send", "Send now", (cx) => act(state, on, cx, () => on.sendNow(item.id)), { disabled: item.typed !== undefined }),
      button("remove", "trash", "Remove", (cx) => {
        if (Date.now() - state.removed < AGAIN) return;
        state.removed = Date.now();
        act(state, on, cx, () => on.remove(item.id));
      }),
    ].filter(Boolean),
  });
  // What happened to it is said in full, under the row: in a narrow chat it would be cut beside the buttons.
  if (!note) return line;
  return v_flex().w_full().min_w(0).flex_none().child(line).child(div().w_full().min_w(0).px(K.SPACE.sm).pb(K.SPACE.xs).child(small(t, note, doubt || old ? tone.warn : undefined)));
}

/**
 * The strip for `queue` (queue.js `list`), or null when nothing waits. `on`: { chat (whose queue this
 * is), edit(id, text), hold(id, on), remove(id), move(id, to), sendNow(id), resend(id), resume(), each
 * a promise; changed(cx): read the queue again and draw; keep(text, cx): put words in this chat's
 * message box }. `high`: what it may take (`shares`); the rows scroll past it, and with no room for a
 * row it is its header until asked.
 */
export function queueStrip(t, queue, state, on, { high = 200 } = {}) {
  const items = queue?.items ?? [];
  // An editor whose message is no longer here keeps its words, unless nothing was typed. (In another
  // chat it stays out of the way, and is there on return.)
  let orphan = state.editing && state.editing.chat === on.chat && !items.some((i) => i.id === state.editing.id) ? state.editing : null;
  if (orphan && !state.saving && !changedWords(state)) state.editing = orphan = null;
  if (!items.length && !queue?.damaged && !state.error && !orphan) return null;
  const tone = K.tones(t), small_ = high < HEAD + ROW, shown = !small_ || state.open;
  const head = h_flex().w_full().flex_none().items_center().gap(K.SPACE.sm).px(K.SPACE.sm)
    .child(div().flex_1().min_w(0).text_size(K.TEXT.xs).text_color(tone.sub)
      .child(`${items.length} queued${queue?.paused ? " · paused" : items.some((i) => (i.state === "waiting" && !tooOld(i)) || i.state === "sending") ? " · sent one at a time when it is free" : " · waits for you"}`))
    .when(Boolean(queue?.paused) && items.length > 0, (x) => x.child(K.button("queue-resume", "Go on", t, (cx) => act(state, on, cx, () => on.resume()), { size: "sm" })))
    .when(small_ && items.length > 0, (x) => x.child(K.button("queue-show", state.open ? "Hide" : "Show", t, (cx) => { state.open = !state.open; cx.notify(); }, { size: "sm", kind: "ghost" })));
  return v_flex().id("queue-strip").w_full().min_w(0).flex_none().gap(K.SPACE.hair).py(K.SPACE.xs).rounded(K.RADIUS.lg).border_1().border_color(t.border).bg(t.surface)
    .role("group").accessibility_label("Queued messages")
    .when(items.length > 0, (x) => x.child(head))
    // A long queue scrolls; the keys go only to what is in sight.
    .when(shown && items.length > 0, (x) => x.child(v_flex().id("queue-rows").w_full().max_h(Math.max(ROW + 30, high - HEAD)).overflow_y_scroll().track_scroll(state.scroll).px(K.SPACE.xs)
      .children(K.inView("queue-rows", state.scroll, items.map((item, n) => row(t, item, n, items.length, state, on))))))
    .when(Boolean(orphan) && !state.saving, (x) => x.child(div().w_full().min_w(0).px(K.SPACE.sm).child(editor(t, state, true))))
    .when(Boolean(queue?.damaged), (x) => x.child(div().px(K.SPACE.sm).child(small(t, "The queue's file can't be read. The next message sets it aside.", tone.warn))))
    .when(Boolean(state.error), (x) => x.child(div().px(K.SPACE.sm).child(small(t, state.error, tone.danger))));
}
