// The Skills page of Settings, after Orca's BotSkillsSection.tsx and BotSkillRowParts.tsx: the bot's own skills with
// which agents load each, the projects the owner linked with theirs, and the Link a project popover. What a skill is and how
// linked ones reach an agent (Claude Code: extra folders at launch; others: a list in the brief) is in store.js.
//
// State, `v.sk` (made here): { loaded, own: { dir, skills }, linked: [{ path, name, status, dir, skills }], open: Set of paths,
// pop: bool, search: InputState, cand: [{ path, name, count }] }.

import { div } from "gpui-kit";
import { v_flex, h_flex, Popover, Input, InputState } from "gpui-base";
import { home, spaces, pickFolder } from "herdr";
import { exec } from "./win.js";
import * as S from "./store.js";
import { ic, small, button } from "./ui.js";
import { tint, group } from "./controls.js";

export const sk = (v) => (v.sk ??= { loaded: false, own: { dir: "", skills: [] }, linked: [], open: new Set(), pop: false, cand: [],
  search: (() => { const s = InputState.new({ placeholder: "Search projects", value: "" }); s.on("change", (_e, cx) => cx.notify()); return s; })() });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const openDir = (dir) => { exec("open", [dir]).catch(() => {}); };

/** The distinct skill names from the bot's own folders and its linked projects, as Orca counts them for the Settings root. */
export function skillsCount(v) {
  const s = v.sk;
  if (!s?.loaded) return null;
  const n = new Set([...s.own.skills.map((x) => x.name), ...s.linked.flatMap((p) => p.skills.map((x) => x.name))]).size;
  return n ? String(n) : "None";
}

/** Reads the bot's skills and its linked projects' (the Settings root counts them too). */
export async function readSkills(v, b) {
  const s = sk(v);
  try { s.own = await S.listSkills(b); } catch { s.own = { dir: `${b.home}/skills`, skills: [] }; }
  try { s.linked = await S.linkedSkills(b); } catch { s.linked = []; }
  s.loaded = true;
}
export function loadSkills(v, b, cx) { cx.spawn(async (cx) => { await readSkills(v, b); cx.notify(); }); }

/** The folders the owner can link: the spaces Herdr has open (and what is already linked), each with its skill count. */
function loadCandidates(v, b, cx) {
  const s = sk(v);
  cx.spawn(async (cx) => {
    const seen = new Map();
    for (const sp of spaces()) if (sp.folder && !seen.has(sp.folder)) seen.set(sp.folder, sp.name || sp.folder.split(/[\\/]/).pop());
    const list = [];
    for (const [path, name] of seen) { const p = (await S.linkedSkills({ skillProjects: [path] }, { [path]: name }))[0]; list.push({ path, name, count: p?.skills.length ?? 0, missing: p?.status === "missing" }); }
    s.cand = list;
    cx.notify();
  });
}
const setLinks = (v, b, paths, cx) => v.act(cx, async () => { await S.setSkillProjects(b, paths); await readSkills(v, b); });

// ---- rows ----

/** Orca's labels: Claude only / Not for Claude / No agent loads it. */
const loadedLabel = (x) => (x.loadedBy.length === 0 ? "No agent loads it" : x.loadedBy.includes("claude") && !x.loadedBy.includes("agents") ? "Claude only" : !x.loadedBy.includes("claude") ? "Not for Claude" : null);

function skillRow(t, x) {
  const label = loadedLabel(x);
  return v_flex().px(12).py(8).gap(2)
    .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(x.name))
      .when(Boolean(label), (el) => el.child(div().flex_none().text_size(11).text_color(label === "No agent loads it" ? "#f97316" : t.muted).child(label))))
    .when(Boolean(x.about), (el) => el.child(div().text_size(12).text_color(t.muted).child(x.about)));
}

function projectRow(v, b, t, p) {
  const s = sk(v), open = s.open.has(p.path), n = p.skills.length;
  const detail = p.status === "missing" ? "This project is no longer in Herdr." : n ? plural(n, "skill", "skills") : "No skills in this project yet. Run your project’s setup to add its skills; they load in the bot’s next chat.";
  const shown = open ? p.skills : p.skills.slice(0, 3);
  return v_flex().id(`proj-${p.path}`).gap(0)
    .child(h_flex().px(12).py(8).gap(10).items_center()
      .child(ic("folder", 16, t.muted))
      .child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(13).font_medium().child(p.name)).child(div().text_size(12).text_color(t.muted).child(detail)))
      .when(Boolean(p.dir), (el) => el.child(small(`proj-open-${p.path}`, "Open folder", t, () => openDir(p.dir))))
      .child(small(`proj-rm-${p.path}`, "Remove", t, (cx) => setLinks(v, b, (b.skillProjects ?? []).filter((x) => x !== p.path), cx))))
    .children(shown.map((x) => div().pl(26).child(skillRow(t, { ...x, loadedBy: ["claude", "agents"] }))))
    .when(n > 3, (el) => el.child(h_flex().id(`proj-more-${p.path}`).pl(38).pb(8).text_size(12).text_color(t.muted).cursor_pointer()
      .on_click((_e, cx) => { if (open) s.open.delete(p.path); else s.open.add(p.path); cx.notify(); }).child(open ? "Show fewer" : `Show ${n - 3} more`)));
}

// ---- Link a project ----

function linkPopover(v, b, t) {
  const s = sk(v), linked = new Set(b.skillProjects ?? []), q = s.search.value().trim().toLowerCase();
  const all = [...s.cand, ...[...linked].filter((p) => !s.cand.some((c) => c.path === p)).map((path) => ({ path, name: path.split(/[\\/]/).pop(), count: 0 }))];
  const shown = all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.path.toLowerCase().includes(q));
  const box = (on) => div().size(16).flex_none().flex().items_center().justify_center().rounded(4).border_1().border_color(on ? t.solid : t.input).bg(on ? t.solid : tint(t.foreground, 0))
    .when(on, (el) => el.child(ic("check", 12, t.solid_foreground)));
  const item = (c) => h_flex().id(`link-${c.path}`).min_h(34).px(8).py(4).gap(8).items_center().rounded(6).cursor_pointer().hover((x) => x.bg(t.hover))
    .on_click((_e, cx) => setLinks(v, b, linked.has(c.path) ? [...linked].filter((p) => p !== c.path) : [...linked, c.path], cx))
    .child(box(linked.has(c.path))).child(v_flex().flex_1().min_w(0).child(div().truncate().text_size(12.5).child(c.name)).child(div().truncate().text_size(11).text_color(t.muted).child(c.path.replace(home(), "~"))))
    .child(div().flex_none().text_size(11).text_color(t.muted).child(c.missing ? "Not available yet" : c.count ? plural(c.count, "skill", "skills") : "No skills"));
  const list = v_flex().id("link-list").w(290).max_h(320).p(6).gap(2).rounded(8).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground)
    .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); s.pop = false; cx.notify(); } })
    .child(h_flex().h(30).px(8).items_center().rounded(6).border_1().border_color(t.input).child(Input.new(s.search).w_full().text_size(12.5)))
    .child(v_flex().id("link-items").flex_1().min_h(0).overflow_y_scrollbar().children(shown.map(item)))
    .when(!shown.length, (el) => el.child(div().px(8).py(8).text_size(12).text_color(t.muted).child("No projects match your search.")))
    .child(h_flex().id("link-folder").h(30).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((x) => x.bg(t.hover)).text_size(12.5)
      .on_click((_e, cx) => cx.spawn(async (cx) => { const dir = await pickFolder({ prompt: "Link a project" }); if (dir && !linked.has(dir)) await setLinks(v, b, [...linked, dir], cx); }))
      .child(ic("plus", 14, t.muted)).child("Choose a folder…"));
  const full = linked.size >= S.MAX_SKILL_PROJECTS;
  const trigger = button("link-open", "Link a project", t, (cx) => { if (!full) { s.pop = !s.pop; if (s.pop) loadCandidates(v, b, cx); cx.notify(); } });
  return Popover.new("link-pop").open(s.pop).anchor("top_left").on_open_change((o, cx) => { s.pop = o; cx.notify(); }).trigger(trigger).when(s.pop, (el) => el.content(list));
}

/** The page: own skills, linked projects, Link a project. */
export function skillsPage(v, b, t) {
  const s = sk(v), agent = S.agentName(S.agentOf(b)), claude = S.driverOf(b) === "claude";
  const own = s.own.skills;
  const ownRows = !s.loaded ? [div().px(12).py(10).text_size(12).text_color(t.muted).child("Reading its skills…")]
    : own.length ? own.map((x) => skillRow(t, x)) : [div().px(12).py(10).text_size(12).text_color(t.muted).child("No skills of its own yet.")];
  return v_flex().gap(12)
    .child(group(t, { title: `${b.name}’s own skills`, id: "g-own-skills", foot: "skills/ in its home, which every agent loads, then any only one agent’s folder holds." }, ownRows))
    .when(s.loaded && own.length > 0, (el) => el.child(h_flex().child(small("skills-folder", "Open folder", t, () => openDir(s.own.dir)))))
    .when(s.linked.length > 0, (el) => el.child(group(t, { title: "Linked projects", id: "g-linked" }, s.linked.map((p) => projectRow(v, b, t, p)))))
    .child(h_flex().child(linkPopover(v, b, t)))
    .when(!claude, (el) => el.child(v_flex().gap(2).px(4).child(div().text_size(12).font_medium().child(`${agent} can’t load these skills directly.`))
      .child(div().text_size(11.5).text_color(t.muted).child(`${b.name} gets a list of them in its instructions and reads one when it fits. They won’t appear in its / menu.`))));
}

