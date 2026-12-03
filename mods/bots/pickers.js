// The item comment box's attachments and pickers (Orca: BotItemCommentBox.tsx, bot-item-comment-pickers.tsx,
// use-bot-item-comment-attachments.ts), as small shared helpers: pills in the text for images ("Image #N"),
// files and long pastes ("Pasted text"), a strip of thumbnails, the attach button, and the `@` and `/` menus.
//
// Every attachment is an InlineToken in the box whose `text` is what the bot reads:
//   image   id "img:<path>"   text "[Image: <path>]"   label "Image #N"
//   file    id "file:<path>"  text "@<path>"           label the file's name
//   paste   id "paste:<n>"    text the pasted text     label "Pasted text"
//   skill   id "skill:<name>" text "/<name>"           label "/<name>"
// Images are copied into the bot's `uploads/` folder.

import { div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec } from "./win.js";
import { pickFiles } from "herdr";
import * as S from "./store.js";
import { clipboardImage } from "./create.js";
import { CLEAR, ic, iconButton } from "./ui.js";

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i, PASTE_MIN = 800, MAX_SKILLS = 4;
const base = (p) => String(p).split(/[\\/]/).pop();

/** The tokens of one kind in the box: [{ range, token }]. */
export const tokensOf = (state, kind) => state.tokens().filter((s) => s.token.id.startsWith(`${kind}:`));
/** What the box says to the bot: its text with every pill spelled out (an image's path, a file's @path, a paste's whole text). */
export function textOf(state) {
  const { text, tokens } = state.content();
  let out = "", at = 0;
  for (const s of [...tokens].sort((a, b) => a.range.start - b.range.start)) { out += text.slice(at, s.range.start) + s.token.text; at = s.range.end; }
  return out + text.slice(at);
}
const insert = (state, token) => { state.replace_with_token(token); };

/** Takes a token out of the box's text (its text goes with it). */
export function removeToken(state, span) {
  const { text, tokens } = state.content(), { start, end } = span.range, cut = end - start;
  state.set_value({ text: text.slice(0, start) + text.slice(end), tokens: tokens.filter((t) => t.token.id !== span.token.id || t.range.start !== start)
    .map((t) => (t.range.start >= end ? { ...t, range: { start: t.range.start - cut, end: t.range.end - cut } } : t)) });
}

/** Puts an image file into the box: copied into the bot's uploads, a pill at the caret. */
export async function addImage(v, b, file) {
  await exec("mkdir", ["-p", `${b.home}/uploads`]);
  const to = `${b.home}/uploads/image-${Date.now()}${/\.[a-z0-9]+$/i.exec(file)?.[0] ?? ".png"}`;
  await exec("cp", [file, to]);
  insert(v.reply, { id: `img:${to}`, text: `[Image: ${to}]`, label: `Image #${tokensOf(v.reply, "img").length + 1}` });
  v.reply.replace(" ");
}
/** Puts a file in as a pill (an image as an image). */
export async function addPath(v, b, path) {
  if (IMAGE.test(path)) { await addImage(v, b, path); return; }
  insert(v.reply, { id: `file:${path}`, text: `@${path}`, label: base(path) });
  v.reply.replace(" ");
}
/** An image on the clipboard (a paste that carried no text). */
export function pasteImage(v, b, cx) {
  cx.spawn(async (cx) => {
    try { const file = await clipboardImage(); if (file) { await addImage(v, b, file); v.replyNote = null; } else v.replyNote = "There's no image on the clipboard."; }
    catch (e) { v.replyNote = `Paste not saved: ${e?.message ?? e}`; }
    cx.notify();
  });
}
/** The paperclip: a file picker. */
export function attach(v, b, cx) {
  cx.spawn(async (cx) => {
    try { for (const p of (await pickFiles({ prompt: "Attach", multiple: true })) ?? []) await addPath(v, b, p); }
    catch (e) { v.replyNote = `Couldn't attach: ${e?.message ?? e}`; }
    cx.notify();
  });
}
/** Files dropped on the box. */
export function dropPaths(v, b, paths, cx) {
  cx.spawn(async (cx) => { try { for (const p of (paths ?? []).slice(0, 10)) await addPath(v, b, p); } catch (e) { v.replyNote = `Couldn't attach: ${e?.message ?? e}`; } cx.notify(); });
}

/** The skills in a comment (at most four ride along, Orca's MAX_SKILL_REFS). */
export const skillsIn = (state) => tokensOf(state, "skill").slice(0, MAX_SKILLS).map((s) => s.token.id.slice(6));

// ---- what a change in the box means: a long paste becomes a pill, a "@" or "/" opens a menu ----

/** Runs on every change of the comment box. `was`: its value before. */
export function changed(v, b, cx) {
  const state = v.reply, text = state.value(), was = v.replyWas ?? "";
  v.replyWas = text;
  if (v.pkBusy) return;
  // A paste of a lot of text at once becomes a "Pasted text" pill.
  if (text.length - was.length >= PASTE_MIN) {
    let s = 0; while (s < was.length && was[s] === text[s]) s++;
    let e = 0; while (e < was.length - s && was[was.length - 1 - e] === text[text.length - 1 - e]) e++;
    const range = { start: s, end: text.length - e };
    if (!state.tokens().some((t) => t.range.start < range.end && t.range.end > range.start)) {
      v.pkBusy = true;
      try { state.replace_range_with_token(range, { id: `paste:${Date.now()}`, text: text.slice(range.start, range.end), label: "Pasted text" }); } catch {}
      v.pkBusy = false; v.replyWas = state.value();
    }
  }
  // "@name" or "/name" before the caret.
  const caret = state.selected_range().end, before = state.value().slice(0, caret);
  const m = /(^|\s)([@/])([^\s@/]*)$/.exec(before);
  if (!m || state.tokens().some((t) => t.range.start < caret && t.range.end >= caret)) { if (v.pk) { v.pk = null; } return; }
  v.pk = { kind: m[2], query: m[3], from: caret - m[3].length - 1, caret, at: v.pk?.kind === m[2] ? v.pk.at : 0 };
  if (m[2] === "@") loadFiles(v, b, cx);
}

const filesFor = new Map(); // bot slug -> its files, read once a minute
async function loadFiles(v, b, cx) {
  const old = filesFor.get(b.slug);
  if (old && Date.now() - old.at < 60000) return;
  filesFor.set(b.slug, { at: Date.now(), list: old?.list ?? null });
  const roots = [b.home, ...(v.projects?.().map((p) => p.path) ?? [])].slice(0, 4);
  const list = [];
  for (const dir of roots) {
    try {
      const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null && { git ls-files 2>/dev/null || find . -maxdepth 3 -type f -not -path "*/.*" -not -path "*/node_modules/*" | sed "s|^\\./||"; } | head -n 400', "sh", dir]);
      for (const f of r.stdout.split("\n").filter(Boolean)) list.push({ name: f, path: `${dir}/${f}`, where: base(dir) });
    } catch {}
  }
  filesFor.set(b.slug, { at: Date.now(), list });
  cx.notify();
}

/** What the open menu offers: [{ label, hint, run(v, state) }]. */
export function choices(v, b) {
  const pk = v.pk;
  if (!pk) return [];
  const q = pk.query.toLowerCase();
  if (pk.kind === "/") {
    // The bot's own skills and its linked projects' (skillsui.js `v.sk`), a name once.
    const all = [...(v.sk?.own.skills ?? []), ...(v.sk?.linked ?? []).flatMap((p) => p.skills)];
    return all.filter((s, i) => all.findIndex((x) => x.name === s.name) === i && s.name.toLowerCase().includes(q)).slice(0, 8)
      .map((s) => ({ label: `/${s.name}`, hint: s.about || "Skill", token: { id: `skill:${s.name}`, text: `/${s.name}`, label: `/${s.name}` } }));
  }
  const bots = (v.bots ?? []).filter((x) => x.slug !== b.slug && x.name.toLowerCase().includes(q)).slice(0, 3)
    .map((x) => ({ label: `@${x.name}`, hint: "Mention bot", text: `@${x.name} ` }));
  const files = (filesFor.get(b.slug)?.list ?? []).filter((f) => !q || f.name.toLowerCase().includes(q)).slice(0, 8)
    .map((f) => ({ label: f.name, hint: f.where, token: IMAGE.test(f.name) ? null : { id: `file:${f.path}`, text: `@${f.path}`, label: base(f.name) }, image: IMAGE.test(f.name) ? f.path : null }));
  return [...bots, ...files];
}

/** Picks one choice: it replaces "@query" in the box. */
export function choose(v, b, item, cx) {
  const pk = v.pk, state = v.reply;
  if (!pk || !item) return;
  v.pk = null; v.pkBusy = true;
  const range = { start: pk.from, end: pk.caret };
  if (item.image) { state.set_selected_range(range); state.replace(""); cx.spawn(async (cx) => { try { await addImage(v, b, item.image); } catch {} cx.notify(); }); }
  else if (item.token) { state.replace_range_with_token(range, item.token); state.replace(" "); }
  else { state.set_selected_range(range); state.replace(item.text); }
  v.pkBusy = false; v.replyWas = state.value();
  cx.notify();
}

/** Up, Down, Tab, Enter, Esc while a menu is open: true when it took the key. */
export function pickerKey(v, b, e, cx) {
  const list = choices(v, b);
  if (!v.pk || !list.length) return false;
  const at = Math.min(v.pk.at, list.length - 1);
  if (e.key === "down") v.pk.at = (at + 1) % list.length;
  else if (e.key === "up") v.pk.at = (at - 1 + list.length) % list.length;
  else if (e.key === "enter" || e.key === "tab") choose(v, b, list[at], cx);
  else if (e.key === "escape") v.pk = null;
  else return false;
  cx.stop_propagation(); cx.notify();
  return true;
}

/** The open menu, above the box. */
export function menu(v, b, t) {
  const list = choices(v, b);
  if (!v.pk) return null;
  const at = Math.min(v.pk.at, Math.max(0, list.length - 1));
  const empty = v.pk.kind === "@" && filesFor.get(b.slug)?.list == null ? "Loading files…" : "No matching commands or skills";
  return v_flex().id("reply-menu").p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover).text_size(12.5).max_h(220).overflow_y_scrollbar()
    .children(list.length ? list.map((c, n) => h_flex().id(`reply-pick-${n}`).h(28).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer().bg(n === at ? t.selected : CLEAR).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => choose(v, b, c, cx))
      .child(div().flex_1().min_w(0).truncate().child(c.label)).child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.dim).child(c.hint)))
      : [div().h(28).px(8).flex().items_center().text_color(t.dim).child(empty)]);
}

/** Thumbnails of the images in the box, each with its remove cross. */
export function thumbs(v, t) {
  const images = tokensOf(v.reply, "img");
  if (!images.length) return null;
  return h_flex().flex_wrap().gap(6).px(4).pt(2)
    .children(images.map((s, n) => h_flex().id(`reply-img-${n}`).relative().size(44).flex_none().rounded(8).overflow_hidden().border_1().border_color(t.border)
      .child(image(s.token.id.slice(4)).size(44))
      .child(h_flex().id(`reply-img-x-${n}`).absolute().top(2).right(2).size(16).items_center().justify_center().rounded(16).bg("#000000aa").cursor_pointer()
        .tooltip("Remove attachment").on_click((_e, cx) => { removeToken(v.reply, s); cx.notify(); }).child(ic("x", 10, "#ffffff"))))
      );
}

/** Pills for the token kinds the box draws itself. */
export function pill(t, ctx) {
  const { token } = ctx, kind = token.id.split(":")[0];
  const icon = kind === "img" ? "image" : kind === "paste" ? "file-text" : kind === "skill" ? "sparkles" : "file-text";
  return h_flex().h(Math.max(18, ctx.line_height - 2)).px(6).gap(4).items_center().rounded(5).bg(ctx.selected ? t.selected : t.raised).border_1().border_color(t.border).text_size(12).text_color(t.foreground)
    .child(ic(icon, 11, t.muted)).child(div().max_w(160).truncate().child(token.label ?? token.text));
}
export { iconButton };
