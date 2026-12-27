// The harness and model picker: one searchable list, drawn as a dialog of its own (from a bot's
// settings and the composer) and as a page of the new-bot form. What is here comes from harness.js.

import { div, svg, image } from "gpui-kit";
import { h_flex, InputState } from "gpui-base";
import { checking, knownAgents } from "herdr";
import * as S from "./store.js";
import * as H from "./harness.js";
import * as K from "./kit.js";
import { copyWorked, ic } from "./ui.js";

/** To call in init(): the search field, the dialog's state, and the first look. */
export function initPicker(v, cx, { look: now = true } = {}) {
  v.hnote = null;
  v.hq = InputState.new({ placeholder: "Search harnesses and models", value: "" });
  v.hq.on("change", (_e, cx) => cx.notify());
  v.hrows = H.rowsNow(); v.hothers = []; v.hlooking = false; v.hcopied = null;
  v.hfolds = new Map(); v.hicons = new Map(); // what was folded or opened by hand; key -> Herdr's program
  v.hplace = placesOf(v.hrows);
  cx.spawn(async (cx) => { await H.loadRecent(); cx.notify(); });
  if (now && !checking()) look(v, cx);
}

/** Looks at the machine again. What was found before is shown at once, and each row as it answers. */
export function look(v, cx, force = false) {
  if (v.hlooking) return;
  v.hlooking = true;
  cx.spawn(async (cx) => {
    const show = (rows) => { v.hrows = rows; S.registerHarnesses(rows); cx.notify(); };
    try {
      const kept = await H.cached();
    if (!v.hplace.size) v.hplace = placesOf(kept);
    show(kept);
      // Agents this file has no entry for, as Herdr itself finds them.
      try {
        const known = await knownAgents();
        S.registerAgents(known);
        v.hicons = new Map(known.filter((a) => a.icon).map((a) => [a.key, a]));
        v.hothers = known.filter((a) => a.installed && !H.entryOf(a.key)).map((a) => ({ key: a.key, name: a.name ?? a.key, state: "ready", version: null, models: [], note: null, command: null }));
      } catch {}
      show(await H.detect({ force, onRow: show, keep: S.put }));
    } catch (e) { v.hnote = `Couldn't look for harnesses: ${e?.message ?? e}`; }
    v.hlooking = false;
    cx.notify();
  });
  cx.notify();
}

// The one in use first, then the harnesses Bots knows, the other agents here, what could be installed.
const place = (row) => (row.state === "absent" ? 4 : !H.entryOf(row.key) ? 3 : ["ready", "signin", "broken"].indexOf(row.state));
const STATE = { ready: "Ready", signin: "Needs sign-in", broken: "Broken", absent: "Not installed" };
// Where each row stood by what was known at opening, so none moves under the pointer while the look
// goes on. Before anything is known, the harnesses keep the order Bots lists them in.
export const placesOf = (rows) => new Map(rows.map((r) => [r.key, place(r)]));
const stand = (v, row) => v.hplace.get(row.key) ?? (v.hlooking && !v.hplace.size && H.entryOf(row.key) ? 0 : place(row));

/** The models a ready row offers, the harness's own choice first. */
export const modelsIn = (row) => (row.key === "claude" ? S.AGENTS.claude.models : [["", "Default"], ...row.models]);

// How many models an opened harness shows, and how many a search: the list is redrawn as it is typed into.
const SHOWN = 12, FOUND = 40;

// Where there are more than fit: the default, the one in use, those chosen lately, then the rest.
function byUse(models, key, chosen) {
  if (models.length <= SHOWN) return models;
  const first = ["", ...(chosen ? [chosen] : []), ...H.recentOf(key)];
  const rank = (id) => { const at = first.indexOf(id); return at < 0 ? first.length : at; };
  return [...models].sort((a, b) => rank(a[0]) - rank(b[0]));
}

// Herdr's own icon for the program, where it has one; else its room, so the names line up.
function pictureOf(v, key, t) {
  const p = v.hicons.get(key);
  if (!p) return div().size(K.ICON.md).flex_none();
  return p.tint ? svg(p.icon).size(K.ICON.md).flex_none().text_color(t.foreground) : image(p.icon).w(K.ICON.md).h(K.ICON.md).flex_none();
}

/**
 * A row for each harness, folded but for the one in use; a search opens those that match. An open
 * one shows its models, or the command to sign in, repair or install it.
 * opts: { agent, model (in use), onPick({ agent, model }, cx) }.
 */
export function harnessRows(v, t, { agent, model, onPick }) {
  const q = v.hq.value().trim().toLowerCase(), { sub, accent } = K.tones(t);
  const words = (text, id) => div().id(id).w_full().px(K.SPACE.lg).text_size(K.TEXT.sm).text_color(sub).child(text);
  const tick = () => ic("check", K.ICON.sm, accent);
  const all = [...v.hrows, ...v.hothers].sort((a, b) => (b.key === agent) - (a.key === agent) || stand(v, a) - stand(v, b));
  const out = [];
  for (const row of all) {
    const named = !q || row.name.toLowerCase().includes(q) || row.key.includes(q);
    const models = row.state === "ready" ? modelsIn(row) : [];
    const hits = named ? models : models.filter(([id, label]) => `${id} ${label}`.toLowerCase().includes(q));
    if (!named && !hits.length) continue;
    const open = q ? true : v.hfolds.get(row.key) ?? row.key === agent, used = row.key === agent;
    const count = models.length - 1; // "Default" is not a model
    // Of an agent Bots knows nothing about, only that it is installed.
    const state = [H.entryOf(row.key) ? STATE[row.state] : "Installed", ...(count > 0 ? [`${count} model${count === 1 ? "" : "s"}`] : [])].join(" · ");
    out.push(K.listRow(`harness-${row.key}`, t, {
      leading: [ic(open ? "chevron-down" : "chevron-right", K.ICON.sm, sub), pictureOf(v, row.key, t)],
      title: row.name, meta: state, strong: used, accessory: used ? tick() : undefined,
      say: `${row.name}, ${state}, ${open ? "open" : "folded"}${used ? ", in use" : ""}`,
      onPress: (cx) => { v.hfolds.set(row.key, !open); cx.notify(); },
    }));
    if (!open) continue;
    if (used && !q && model && row.state === "ready" && row.models.length && !models.some(([id]) => id === model)) out.push(words(`The model in use, ${model}, is no longer offered. Pick another.`, `harness-${row.key}-gone`));
    if (row.note) out.push(words(row.note, `harness-${row.key}-note`));
    if (row.state === "ready" && !H.modesOf(row.key).length) out.push(words("Can’t be told to ask you first: it goes by its own settings.", `harness-${row.key}-asks`));
    const cap = q ? FOUND : SHOWN;
    for (const [id, label] of byUse(hits, row.key, used ? model : null).slice(0, cap)) {
      const on = used && id === (model ?? ""), provider = id.includes("/") ? id.slice(0, id.indexOf("/")) : "";
      out.push(K.listRow(`pick-${row.key}-${id || "default"}`, t, {
        title: label, hug: true, dense: true, selected: on, indent: K.SPACE.xl,
        accessory: [...(provider ? [div().flex_none().text_size(K.TEXT.xs).text_color(sub).child(provider)] : []), ...(on ? [tick()] : [])],
        say: `${row.name}, ${label}${provider ? `, ${provider}` : ""}${on ? ", chosen" : ""}`,
        onPress: (cx) => onPick({ agent: row.key, model: id }, cx),
      }));
    }
    if (hits.length > cap) out.push(words(`${hits.length - cap} more: search to find one.`, `harness-${row.key}-more`));
    if (row.command) out.push(K.listRow(`command-${row.key}`, t, {
      title: row.command, dense: true, indent: K.SPACE.xl,
      trailing: K.button(`copy-${row.key}`, v.hcopied === row.key ? "Copied" : "Copy", t, (cx) => cx.spawn(async (cx) => {
        if (await copyWorked(row.command)) v.hcopied = row.key;
        cx.notify();
      }), { size: "sm", kind: "ghost" }),
    }));
  }
  if (!out.length) out.push(words(v.hrows.length ? "Nothing matches." : "Looking for harnesses on this computer…", "harness-none"));
  return out;
}

/** The whole picker as a dialog. opts: as harnessRows, and { detail, onClose(cx), state (the dialog's own), focused (the search) }. */
export function pickerFrame(v, t, { detail, onClose, fit, state, focused, ...pick }) {
  return K.dialogFrame("harness-picker", t, {
    fit, state, title: "Harness and model", detail, onClose,
    tools: [K.button("harness-again", v.hlooking ? "Looking…" : "Look again", t, (cx) => look(v, cx, true), { size: "sm", disabled: v.hlooking })],
    top: [K.textField("harness-search", v.hq, t, { icon: "search", label: "Search harnesses and models", focused })],
    body: [...(v.hnote ? [div().id("harness-error").px(K.SPACE.sm).text_size(K.TEXT.sm).text_color(K.tones(t).danger).child(v.hnote)] : []), ...harnessRows(v, t, pick)],
  });
}
