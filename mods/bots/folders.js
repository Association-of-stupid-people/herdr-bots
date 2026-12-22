// Bot folders in the sidebar. ~/.herdr/bots-state/folders.json holds only what a folder is:
//   { "folders": [{ "id", "name", "folded", "keys": [bot slug or "g:<group id>"] }] }
// Where folders, bots and groups stand is the one manual order the sidebar already keeps
// ("bots.order", a folder in it as "folder:<id>"), which 0.2.0 reads past. A key whose bot is
// missing or removed is kept and simply not drawn: it may be a folder that can't be read today.

import { home, readTextFile, writeTextFile, notify } from "herdr";
import { exec } from "./win.js";

export const NAME_MAX = 55;
const dir = () => `${home()}/.herdr/bots-state`;
export const foldersPath = () => `${dir()}/folders.json`;
export const folderKey = (id) => `folder:${id}`;
export const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The folders of a file's text, as they are drawn: each id once, each key in one folder. Throws on a file that isn't one. */
export function parse(raw) {
  if (raw == null || !raw.trim()) return [];
  const data = JSON.parse(raw);
  if (!Array.isArray(data?.folders)) throw new Error("it holds no list of folders");
  const ids = new Set(), claimed = new Set(), out = [];
  for (const f of data.folders) {
    if (!f || typeof f.id !== "string" || !/^[\w.:-]{1,64}$/.test(f.id) || ids.has(f.id)) continue;
    ids.add(f.id);
    const keys = (Array.isArray(f.keys) ? f.keys : []).filter((k) => typeof k === "string" && k && !claimed.has(k) && claimed.add(k));
    out.push({ ...f, name: String(f.name ?? "").trim().slice(0, NAME_MAX) || "Folder", folded: f.folded === true, keys });
  }
  return out;
}

// The file's text and folders. One that isn't readable is moved aside, never written over, and said.
async function load() {
  const path = foldersPath(), raw = await readTextFile(path);
  try { return { raw, folders: parse(raw) }; }
  catch (e) {
    const aside = `${path}.${Date.now()}.bak`;
    const r = await exec("mv", ["--", path, aside]);
    if (r.code !== 0 && (await readTextFile(path)) != null) throw new Error(`Couldn't read your bot folders (${path}): ${e?.message ?? e}. Fix the file or delete it.`);
    if (r.code === 0) notify({ title: `Your bot folders couldn't be read (${e?.message ?? e}). The file is kept as ${aside}; put it back once fixed.`, level: "error" });
    return { raw: null, folders: [] };
  }
}

export const readFolders = async () => (await load()).folders;

/**
 * Changes the file as it is now, so two windows don't undo each other. `change(folders)` returns
 * the new list. Written beside it and moved over it, so a crash half way leaves the old file.
 * Returns what it holds afterwards.
 */
export async function changeFolders(change) {
  await exec("mkdir", ["-p", dir()]);
  for (let i = 0; ; i++) {
    const { raw, folders } = await load();
    const next = change(folders);
    const text = `${JSON.stringify({ folders: next }, null, 2)}\n`;
    if (text === raw) return next;
    const tmp = `${foldersPath()}.${newId()}.tmp`;
    await writeTextFile(tmp, text, null);
    const same = (await readTextFile(foldersPath())) === raw; // else another window wrote meanwhile
    const r = same ? await exec("mv", ["-f", "--", tmp, foldersPath()]) : null;
    if (r?.code === 0) return next;
    await exec("rm", ["-f", "--", tmp]);
    if (i >= 5) throw new Error(r?.stderr?.trim() || "the file keeps changing");
  }
}

/** The list with one key taken out of every folder, and put into `id`'s (null: none). */
export const fileInto = (folders, key, id) => folders.map((f) => {
  const rest = f.keys.filter((k) => k !== key);
  if (f.id === id) return { ...f, keys: [...rest, key] };
  return rest.length === f.keys.length ? f : { ...f, keys: rest };
});

/**
 * The sidebar's tree: folders and the entries in none, in order, each folder with its members.
 * `entries`: every bot and group, already sorted. In the manual order folders stand among the
 * rest (one never placed goes on top); sorted any other way they come first.
 */
export function arrange(entries, folders, manual, order) {
  const home_ = new Map(folders.flatMap((f) => f.keys.map((k) => [k, f.id])));
  const rows = folders.map((folder) => ({ kind: "folder", key: folderKey(folder.id), folder, name: folder.name, members: [], at: Infinity }));
  const byId = new Map(rows.map((r) => [r.folder.id, r]));
  const loose = [];
  for (const e of entries) {
    const row = byId.get(home_.get(e.key));
    if (row) row.members.push({ ...e, in: row.folder.id }); else loose.push(e);
  }
  const at = (e) => order.indexOf(e.key);
  if (!manual) return [...rows.sort((a, b) => at(a) - at(b)), ...loose];
  return [...rows, ...loose].sort((a, b) => at(a) - at(b) || b.at - a.at || 0);
}

/** The rows drawn: a folded folder's members are not among them. */
export const visible = (tree) => tree.flatMap((r) => (r.kind === "folder" && !r.folder.folded ? [r, ...r.members] : [r]));
/** Every key in the tree's order, folded or not. */
export const flatten = (tree) => tree.flatMap((r) => (r.kind === "folder" ? [r.key, ...r.members.map((m) => m.key)] : [r.key]));

/**
 * Puts `key` somewhere else: `to` = { folder: id | null, relativeTo?: key, after? }. A folder
 * takes its members along and only ever stands among the loose rows. Returns { folders, order },
 * or null when nothing would change.
 */
export function moveEntry(tree, folders, key, to) {
  const before = flatten(tree);
  const headers = tree.filter((r) => r.kind === "folder");
  const blockOf = (k) => { const h = headers.find((r) => r.key === k); return h ? [k, ...h.members.map((m) => m.key)] : [k]; };
  const moving = blockOf(key), isFolder = headers.some((r) => r.key === key);
  const parent = (k) => headers.find((r) => r.members.some((m) => m.key === k))?.folder.id ?? null;
  const folder = isFolder ? null : to.folder ?? null;
  let anchor = to.relativeTo ?? null;
  if (isFolder && anchor && parent(anchor)) anchor = folderKey(parent(anchor));
  if ((anchor && moving.includes(anchor)) || !before.includes(key)) return null;
  const next = before.filter((k) => !moving.includes(k));
  let index = next.length;
  if (anchor) {
    index = next.indexOf(anchor);
    if (index < 0) return null; // gone meanwhile
    // After a folder that stays outside it: past all it holds.
    if (to.after) index += folder && folderKey(folder) === anchor ? 1 : blockOf(anchor).filter((k) => !moving.includes(k)).length;
  } else if (folder) {
    const block = blockOf(folderKey(folder)).filter((k) => !moving.includes(k));
    index = next.indexOf(block[block.length - 1]) + 1;
  }
  next.splice(index, 0, ...moving);
  const refiled = !isFolder && parent(key) !== folder;
  if (!refiled && next.every((k, i) => k === before[i])) return null;
  return { folders: refiled ? fileInto(folders, key, folder) : folders, order: next, refiled };
}

/**
 * Where a row dragged to `y` (pixels from the list's first row) would land. `rows`: what is
 * drawn, `heights` theirs. Returns moveEntry's `to`, plus `line` (the row the drop line goes
 * before) or `into` (the folder row that lights up); null over itself.
 */
export function dropAt(rows, heights, key, y) {
  if (!rows.length) return null;
  let j = 0, top = 0;
  while (j < rows.length - 1 && y >= top + heights[j]) top += heights[j++];
  const rel = Math.max(0, Math.min(1, (y - top) / heights[j]));
  const row = rows[j];
  if (key.startsWith("folder:")) {
    // Folders only stand among loose rows: the whole block under the pointer counts as one.
    const id = row.in ?? (row.kind === "folder" ? row.folder.id : null);
    let from = j, end = j;
    if (id) { from = rows.findIndex((r) => r.key === folderKey(id)); end = from; while (rows[end + 1]?.in === id) end++; }
    const target = rows[from].key;
    if (target === key) return null;
    const sum = (a, b) => heights.slice(a, b).reduce((n, h) => n + h, 0);
    const after = y > sum(0, from) + sum(from, end + 1) / 2;
    return { folder: null, relativeTo: target, after, line: after ? end + 1 : from };
  }
  if (row.key === key) return null;
  if (row.kind === "folder") {
    const id = row.folder.id;
    if (rel > 0.25 && rel < 0.75) return { folder: id, into: id };
    const after = rel >= 0.75;
    return { folder: after && !row.folder.folded ? id : null, relativeTo: row.key, after, line: after ? j + 1 : j };
  }
  const after = rel > 0.5;
  return { folder: row.in ?? null, relativeTo: row.key, after, line: after ? j + 1 : j };
}
