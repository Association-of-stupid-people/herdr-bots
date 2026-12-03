// "Import from another app" (Orca: BotImportDialog): the bots OpenClaw, Hermes and OpenBot keep on this computer, or
// the folder another app's bot wrote out; then a name, a picture, the agent and any extra files. A bot that was
// imported before says so, and offers "Update" instead (it asks the bot to look again). `v.im` holds its state.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { exec } from "./win.js";
import { home, props, closeOverlay, checking, pickFolder, pickFiles } from "herdr";
import * as S from "./store.js";
import { importBot, importPackage, chooseZip, EXPORT_PROMPT, nameFromExport, freeName } from "./create.js";
import { MASCOTS, TILES, ic, picture, spinner, button } from "./ui.js";
import { openPanel } from "./nav.js";
import { picker, pickerState } from "./pictures.js";
import { agentState, loadAgents, agentField } from "./agentpick.js";
import { findImportSources, IMPORT_APPS } from "./importsrc.js";
import { popover, fieldLabel, field } from "./widgets.js";

const close = () => closeOverlay(props()?.overlay);
const basename = (p) => String(p).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const tilde = (p) => String(p).replace(home().replace(/\\/g, "/"), "~");

/** The message an "Update" leaves in the bot's composer: look at the old bot again. */
export const updateDraft = (bot, source, label) => `Look at "${bot.name}" in ${label} again (${source.path}) and bring over what changed since you were set up from it: new or edited persona, memory, skills and routines. Tell me what you updated.`;

export function initImport(v, cx) {
  const p = props() ?? {};
  const im = v.im = { step: "pick", sources: null, app: p.app ?? null, bot: null, folder: null, files: [], busy: false, note: null, ag: agentState(), picking: false, copied: false,
    form: { agent: "claude", model: "", effort: "", permission: "edits", pinned: false, mascot: MASCOTS[Math.floor(Math.random() * MASCOTS.length)], color: TILES[0][1], outfit: "", image: null }, bots: [] };
  im.name = InputState.new({ placeholder: "Name your bot", value: "" });
  im.name.on("change", (_e, cx) => cx.notify());
  im.reply = TextareaState.new({ placeholder: "Paste what the old bot replied (optional)", value: "" });
  im.reply.set_auto_grow(3, 6);
  if (checking()) return;
  im.pic = pickerState(cx);
  loadAgents(im.ag, im.form, cx);
  cx.spawn(async (cx) => {
    try { im.bots = await S.listBots(); } catch {}
    try { im.sources = await findImportSources(im.bots); } catch { im.sources = []; }
    cx.notify();
  });
}

const choose = (im, cx, patch) => {
  Object.assign(im, patch, { step: "form", note: null });
  if (!im.name.value().trim()) im.name.set_value(patch.bot?.name ?? nameFromExport(patch.folder ?? "") ?? "");
  cx.notify();
};

/** A file or folder dropped on the dialog: a folder is the export folder; files go with the bot as extras. */
async function dropped(im, paths, cx) {
  for (const path of paths.slice(0, 20)) {
    const dir = (await exec("test", ["-d", path])).code === 0;
    if (dir && im.step === "pick") choose(im, cx, { app: "export", bot: null, folder: path });
    else if (dir && im.app === "export" && !im.folder) { im.folder = path; if (!im.name.value().trim()) im.name.set_value(nameFromExport(path)); }
    else if (!im.files.includes(path)) im.files.push(path);
  }
  cx.notify();
}

function go(v, cx, update) {
  const im = v.im, name = im.name.value().trim();
  if (im.busy || (!name && !update)) return;
  im.busy = true; im.note = null;
  cx.spawn(async (cx) => {
    try {
      const bots = await S.listBots(), f = im.form;
      let from;
      if (im.app === "export") {
        if (!im.folder) throw new Error("Choose the folder the old bot made.");
        from = { app: "export", folder: im.folder, files: im.files, reply: im.reply.value() };
      } else from = { app: im.app, path: im.bot.absolutePath, agent: im.bot.agent, oldName: im.bot.name, files: im.files };
      const slug = await importBot(from, freeName(name, bots), { agent: f.agent, model: f.model, effort: f.effort, permission: f.permission === "edits" ? "" : f.permission,
        mascot: f.mascot, color: f.color, outfit: f.outfit, picture: f.image }, bots);
      openPanel({ slug }, name); close();
      return;
    } catch (e) { im.note = String(e?.message ?? e); }
    im.busy = false; cx.notify();
  });
  cx.notify();
}

export function renderImport(v, t) {
  const im = v.im, f = im.form;
  const frame = v_flex().id("bots-import").size_full().bg(t.surface).text_color(t.foreground).text_size(13).on_drop((e, cx) => { dropped(im, e.paths ?? [], cx); });
  const head = (title, detail, back) => h_flex().px(20).pt(18).pb(8).gap(10).flex_none().items_start()
    .when(back, (el) => el.child(div().id("im-back").mt(1).size(24).flex().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { im.step = "pick"; im.note = null; cx.notify(); }).child(ic("chevron-left", 16, t.muted))))
    .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(15).font_semibold().child(title)).when(Boolean(detail), (el) => el.child(div().text_size(12.5).text_color(t.muted).child(detail))));
  if (im.step === "pick") {
    const sources = (im.sources ?? []).filter((s) => !im.app || im.app === "export" || s.app === im.app);
    const bot = (source, b) => h_flex().id(`im-${source.app}-${b.agent}`).px(8).py(8).gap(10).flex_none().items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (!b.importedAs) choose(im, cx, { app: source.app, bot: b, folder: null }); })
      .child(v_flex().flex_1().min_w(0).child(div().text_size(13).font_medium().truncate().child(b.name)).child(div().text_size(12).text_color(t.muted).truncate().child(b.path))
        .when(Boolean(b.importedAs), (el) => el.child(h_flex().pt(2).gap(4).items_center().text_size(11.5).text_color(t.muted).child(ic("circle-check", 12, t.muted)).child(`Came from this bot: ${b.importedAs.name}`))))
      .child(b.importedAs
        ? h_flex().id(`im-up-${source.app}-${b.agent}`).h(26).px(10).items_center().rounded(6).border_1().border_color(t.input).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => { openPanel({ slug: b.importedAs.slug, draft: updateDraft(b, b, IMPORT_APPS[source.app]) }, b.importedAs.name); close(); }).child(`Update ${b.importedAs.name}`)
        : h_flex().h(26).px(10).items_center().rounded(6).border_1().border_color(t.input).text_size(12).child("Import"));
    return frame
      .child(head("Import from another app", "Bring a bot over from OpenClaw, Hermes or OpenBot, or from the files another app's bot wrote out."))
      .child(v_flex().px(14).pt(4).gap(4).flex_1().min_h(0).overflow_y_scrollbar()
        .when(im.sources == null, (el) => el.child(h_flex().p(10).gap(8).items_center().text_color(t.muted).child(spinner(12, t.muted)).child("Looking for bots on this computer…")))
        .children(sources.flatMap((s) => [h_flex().h(28).px(8).items_center().text_size(12).font_semibold().text_color(t.muted).child(`${IMPORT_APPS[s.app]} · ${s.home}`), ...s.bots.map((b) => bot(s, b))]))
        .when(im.sources != null && !sources.length, (el) => el.child(div().p(10).text_size(12.5).text_color(t.muted).child("No bots found from other apps here.")))
        .child(div().h(1).my(6).bg(t.border))
        .child(h_flex().id("im-export").px(8).py(8).gap(10).items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => choose(im, cx, { app: "export", bot: null, folder: null }))
          .child(ic("folder", 16, t.muted)).child(v_flex().flex_1().child(div().text_size(13).font_medium().child("Another app")).child(div().text_size(12).text_color(t.muted).child("Ask the old bot to write out its setup, then choose the folder (or drop it here)."))))
        .child(h_flex().id("im-zip").px(8).py(8).gap(10).items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => cx.spawn(async (cx) => {
            try { const zip = await chooseZip(); if (!zip) return; im.busy = true; cx.notify(); const slug = await importPackage(zip, await S.listBots()); close(); openPanel({ slug }); } catch (e) { im.note = String(e?.message ?? e); }
            im.busy = false; cx.notify();
          }))
          .child(ic("download", 16, t.muted)).child(v_flex().flex_1().child(div().text_size(13).font_medium().child("A Herdr bot package")).child(div().text_size(12).text_color(t.muted).child("A .zip made by Export in another Herdr."))))
        .when(Boolean(im.note), (el) => el.child(div().px(8).pt(6).text_size(12).text_color(t.ansi1).child(im.note))))
      .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end().child(button("im-close", "Close", t, () => close())));
  }
  const exportMode = im.app === "export", name = im.name.value().trim();
  const ready = name && !im.busy && (!exportMode || im.folder);
  const label = exportMode ? "another app" : IMPORT_APPS[im.app];
  const tile = div().id("im-face").relative().flex_none().size(64).child(picture(f, 56))
    .child(div().absolute().right(0).bottom(0).size(20).rounded(20).flex().items_center().justify_center().bg(t.surface).border_1().border_color(t.border).child(ic("pencil", 11, t.muted)));
  const step = (n, title) => h_flex().gap(8).items_center().child(h_flex().size(18).rounded(18).flex_none().items_center().justify_center().bg(t.background).text_size(10.5).text_color(t.muted).child(String(n))).child(div().text_size(12.5).font_semibold().child(title));
  return frame
    .child(head(exportMode ? "Bring a bot from another app" : `Import ${im.bot.name}`, exportMode ? "The new bot reads the old one's files itself in its first turn, and tells you what it brought over." : `From ${label}, ${im.bot.path}`, true))
    .child(v_flex().px(20).pt(6).gap(12).flex_1().min_h(0).overflow_y_scrollbar()
      .child(h_flex().gap(12).items_center()
        .child(popover("im-pic", im, "picking", t, tile, v_flex().p(12).w(330).child(picker("im", f, t, (patch, cx) => { Object.assign(f, patch); cx.notify(); }, im.pic, name || "import")), 354))
        .child(div().flex_1().min_w(0).child(field(im.name, t))))
      .when(exportMode, (el) => el.child(v_flex().gap(8)
        .child(step(1, "Paste this message into the old bot"))
        .child(div().p(10).rounded(8).bg(t.background).text_size(12).text_color(t.muted).child(EXPORT_PROMPT))
        .child(h_flex().child(button("im-copy", im.copied ? "Copied" : "Copy message", t, (cx) => {
          exec("sh", ["-c", 'if command -v pbcopy >/dev/null; then printf %s "$1" | pbcopy; else printf %s "$1" | clip; fi', "sh", EXPORT_PROMPT]).catch(() => {}); im.copied = true; cx.notify(); })))
        .child(step(2, "Choose the folder it made, and paste its reply"))
        .child(h_flex().gap(8).items_center()
          .child(button("im-folder", im.folder ? "Change folder…" : "Choose folder…", t, (cx) => cx.spawn(async (cx) => {
            const from = await pickFolder({ prompt: "Choose the old bot's export folder" });
            if (from) { im.folder = from; if (!name) im.name.set_value(nameFromExport(from)); }
            cx.notify();
          })))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(im.folder ? tilde(im.folder) : "~/Downloads/<its name>-export")))
        .child(div().p(10).rounded(8).border_1().border_color(t.input).bg(t.background).child(Textarea.new(im.reply).w_full().text_size(12.5)))))
      .child(agentField("im", f, im.ag, t))
      .child(v_flex().gap(4).child(fieldLabel("Other files to bring", t))
        .child(h_flex().flex_wrap().gap(6).items_center()
          .children(im.files.map((p, i) => h_flex().id(`im-file-${i}`).h(24).px(8).gap(6).items_center().rounded(12).border_1().border_color(t.border).text_size(12).child(ic("file", 12, t.muted)).child(basename(p))
            .child(div().id(`im-file-x-${i}`).cursor_pointer().on_click((_e, cx) => { im.files.splice(i, 1); cx.notify(); }).child(ic("x", 11, t.muted)))))
          .child(h_flex().id("im-add").h(24).px(8).gap(5).items_center().rounded(12).border_1().border_color(t.input).text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => cx.spawn(async (cx) => { const picked = await pickFiles({ prompt: "Choose files to bring", multiple: true }); for (const p of picked ?? []) if (!im.files.includes(p)) im.files.push(p); cx.notify(); })).child(ic("plus", 12, t.muted)).child("Add files")))
        .child(div().text_size(11.5).text_color(t.dim).child("You can also drop files or a folder on this window.")))
      .when(Boolean(im.note), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(im.note))))
    .child(h_flex().px(20).pb(18).pt(10).gap(8).flex_none().justify_end()
      .child(h_flex().id("im-go").h(28).px(12).gap(8).items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium()
        .when(Boolean(ready), (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => go(v, cx, false))).when(!ready, (el) => el.opacity(0.45))
        .when(im.busy, (el) => el.child(spinner(12, t.solid_foreground))).child("Import bot")));
}

