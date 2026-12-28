// What another window, or a bot, changes on disk is shown: every kind of change, with the watch
// naming the files as macOS and Linux do and as Windows does. And nothing kept in a window can send
// a room's message to a bot that was taken out of it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { fake, reset, mod, mount, makeBot, idle, texts } from "./support/harness.mjs";
import { env, LAYOUT } from "./ui-helpers.mjs";
import { quick } from "./support/inprocess.mjs";

quick();

const slash = (p) => p.replaceAll("\\", "/");
/** The two ways a watch names a file. */
const SHAPES = { unix: (p) => slash(p), windows: (p) => `\\\\?\\${slash(p).replaceAll("/", "\\")}` };

/** Every file and folder under `dir`, with what tells a change of it. */
async function disk(dir, out = new Map()) {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) { out.set(p, "dir"); await disk(p, out); } else { const s = await stat(p); out.set(p, `${s.mtimeMs}:${s.size}`); }
  }
  return out;
}
/** What a recursive watch reports: files written, come or gone, and the folders things came or went in. */
function differences(was, now, root) {
  const out = new Set(), parent = (p) => p.slice(0, p.lastIndexOf("/"));
  for (const p of new Set([...was.keys(), ...now.keys()])) {
    if (was.get(p) === now.get(p)) continue;
    out.add(p);
    if ((!was.has(p) || !now.has(p)) && parent(p) !== root) out.add(parent(p));
  }
  return [...out];
}

/** The sidebar and the bot view over three bots on disk, as two copies of the mod are. */
async function windows() {
  reset({ layout: LAYOUT });
  env.state = null;
  fake.shared.set("bots.view", true);
  for (const slug of ["ada", "bea", "cid"]) await makeBot(slug, { first: false });
  const { default: Bots } = await mod("bots/main.js");
  const sidebar = await mount(Bots, { role: "sidebar", block: "bots" }), view = await mount(Bots, { role: "view" });
  view.view.pick("ada", view.cx);
  await idle();
  const show = (m, role) => { fake.props = role === "sidebar" ? { role, block: "bots" } : { role }; return texts(m.draw()).join("\n"); };
  return {
    v: view.view, cx: view.cx, side: sidebar.view, sideCx: sidebar.cx,
    sidebar: () => show(sidebar, "sidebar"), view: () => show(view, "view"),
  };
}
/** Makes a change from outside, then tells both copies of it as their watches would. */
async function outside(shape, change) {
  const roots = [slash(`${fake.home}/.herdr/bots`), slash(`${fake.home}/.herdr/bot-groups`)];
  const was = [];
  for (const root of roots) was.push(await disk(root));
  await new Promise((r) => setTimeout(r, 20)); // so a rewrite has another time
  await change();
  for (const [n, root] of roots.entries()) {
    const paths = differences(was[n], await disk(root), root);
    if (!paths.length) continue;
    const told = fake.watchers.filter((w) => slash(w.path) === root);
    assert.ok(told.length >= 2, `both copies watch ${root}`);
    fake.watchers = fake.watchers.filter((w) => !told.includes(w));
    for (const w of told) w.done(paths.map(SHAPES[shape]));
  }
  await idle();
}
const at = (rest) => `${fake.home}/.herdr/bots/${rest}`;
const json = async (path, change) => writeFile(path, JSON.stringify(change(JSON.parse(await readFile(path, "utf8"))), null, 2) + "\n");

test("sidebar folders made, renamed and removed outside are shown within two seconds", async () => {
  const m = await windows();
  const F = await mod("bots/folders.js");
  const later = async () => { m.sideCx.tick(2000); await idle(); return m.sidebar(); };
  await F.changeFolders(() => [{ id: "f1", name: "Seabirds", folded: false, keys: ["ada"] }]);
  assert.match(await later(), /Seabirds/, "made");
  await F.changeFolders((all) => all.map((f) => ({ ...f, name: "Waders" })));
  assert.match(await later(), /Waders/, "renamed");
  await F.changeFolders(() => []);
  assert.doesNotMatch(await later(), /Waders/, "removed");
});

for (const shape of Object.keys(SHAPES)) {
  test(`groups made, joined, left, renamed and removed outside are shown (${shape} paths)`, async () => {
    const m = await windows();
    const { v, cx } = m;
    const G = await mod("bots/groups.js"), S = await mod("bots/store.js");
    const bots = async () => await S.listBots();
    let group;
    await outside(shape, async () => { const all = await bots(); group = await G.createGroup("Crew", all.filter((b) => b.slug !== "cid")); });
    assert.match(m.sidebar(), /Crew/, "a new group is listed");
    v.openGroup(group.id, cx);
    await idle();
    assert.match(m.view(), /Ada, Bea/);
    const members = async (...slugs) => { const all = await bots(); await outside(shape, async () => G.setMembers((await G.listGroups())[0], "Crew", all.filter((b) => slugs.includes(b.slug)), all)); };
    await members("ada", "bea", "cid");
    assert.match(m.view(), /Ada, Bea, Cid/, "a member added");
    await members("ada", "cid");
    assert.match(m.view(), /Ada, Cid/, "a member removed");
    assert.doesNotMatch(m.view(), /@Bea/);
    await outside(shape, async () => { const all = await bots(); await G.setMembers((await G.listGroups())[0], "Night shift", all.filter((b) => b.slug !== "bea"), all); });
    assert.match(m.sidebar(), /Night shift/, "renamed");
    assert.match(m.view(), /Night shift/);
    await outside(shape, async () => G.removeGroup((await G.listGroups())[0], await bots()));
    assert.doesNotMatch(m.sidebar(), /Night shift/, "removed");
    assert.equal(v.room, null);
  });

  test(`bots and what is in them, changed outside, are shown (${shape} paths)`, async () => {
    const m = await windows();
    const { v, cx } = m;
    const tab = async (side) => { v.tab(side, cx); await idle(); };
    await outside(shape, async () => { await makeBot("dee", { first: false }); });
    assert.match(m.sidebar(), /Dee/, "a new bot");
    await outside(shape, () => json(at("dee/bot.json"), (b) => ({ ...b, name: "Dora" })));
    assert.match(m.sidebar(), /Dora/, "a bot renamed");
    await outside(shape, async () => { await mkdir(`${fake.home}/.herdr/bots-removed`, { recursive: true }); await rename(at("dee"), `${fake.home}/.herdr/bots-removed/dee`); });
    assert.doesNotMatch(m.sidebar(), /Dora|Dee/, "a bot removed");

    await tab("home");
    await outside(shape, () => writeFile(at("ada/items/7.json"), JSON.stringify({ n: 7, title: "Count the herons", status: "working" })));
    assert.match(m.view(), /Count the herons/, "an item");
    await outside(shape, () => rm(at("ada/items/7.json")));
    assert.doesNotMatch(m.view(), /Count the herons/, "an item gone");
    await outside(shape, async () => { await mkdir(at("ada/automations"), { recursive: true }); await writeFile(at("ada/automations/a.json"), JSON.stringify({ name: "Morning round", cron: "0 9 * * *", prompt: "go" })); });
    assert.match(m.view(), /Morning round/, "an automation");
    await tab("memory");
    await outside(shape, () => writeFile(at("ada/MEMORY.md"), "# Memory\n- the owner likes long rivers\n"));
    assert.match(m.view(), /likes long rivers/, "memory");
    await tab("soul");
    await outside(shape, () => writeFile(at("ada/SOUL.md"), "# ada\n\nAnswer like a lighthouse keeper.\n"));
    assert.match(m.view(), /lighthouse keeper/, "the soul");
    await tab("settings");
    await outside(shape, async () => { await mkdir(at("ada/.claude/skills/tide-tables"), { recursive: true }); await writeFile(at("ada/.claude/skills/tide-tables/SKILL.md"), "---\nname: tide-tables\ndescription: Reads tides.\n---\n"); });
    assert.match(m.view(), /tide-tables/, "a skill");
    await outside(shape, () => json(at("ada/bot.json"), (b) => ({ ...b, paused: true })));
    assert.match(m.view(), /Paused/, "a setting");
    await tab("home");
    await outside(shape, () => json(at("ada/bot.json"), (b) => ({ ...b, chats: [{ id: "c9", title: "Tides", session: "99999999-9999-4999-8999-999999999999" }] })));
    assert.match(m.view(), /Tides/, "a chat");
  });
}

test("only what is known not to be drawn is passed over; anything else reads everything", async () => {
  const m = await windows();
  const { v } = m, root = v.root;
  for (const shape of Object.values(SHAPES)) {
    const of = async (...paths) => { const only = await v.changedIn(paths.map((p) => shape(`${root}/${p}`))); return only && [...only].map(([slug, parts]) => `${slug}: ${[...parts].join(" ")}`).join("; "); };
    assert.equal(await of("ada/CLAUDE.md", "ada/items.md", "ada/bots.md", "ada/projects.md", "ada/uploads/a.png", "ada/.claude", "ada/.claude/settings.local.json", "ada"), "");
    assert.equal(await of("ada/items/1.json", "ada/items", "bea/.claude/skills/x/SKILL.md", "bea/MEMORY.md"), "ada: items; bea: .claude/skills memory.md");
    assert.equal(await of("ada/notes-from-the-bot.txt"), null, "a path it doesn't know");
    assert.equal(await of("ada/.claude/agents/x.md"), null);
    assert.equal(await of("zed/items/1.json"), null, "a bot it doesn't know");
    assert.equal(await of("ada/items/1.json", "stray.txt"), null);
  }
  // A share's name and the drive letter's case.
  v.root = "//server/share/.herdr/bots";
  assert.notEqual(await v.changedIn(["\\\\?\\UNC\\server\\share\\.herdr\\bots\\ada\\items\\1.json"]), null);
  v.root = "D:\\Home\\.herdr\\bots";
  assert.notEqual(await v.changedIn(["\\\\?\\d:\\home\\.herdr\\bots\\ada\\items\\1.json"]), null);
  assert.equal(await v.changedIn(["\\\\?\\E:\\Home\\.herdr\\bots\\ada\\items\\1.json"]), null);
});

test("a room's message never goes to a bot that was taken out, whatever a window still thinks", async () => {
  const m = await windows();
  const { v, cx } = m;
  const G = await mod("bots/groups.js"), S = await mod("bots/store.js");
  const all = await S.listBots();
  const group = await G.createGroup("Crew", all.filter((b) => b.slug !== "cid"));
  await v.reload(cx); await idle();
  v.openGroup(group.id, cx); await idle();
  const sent = [];
  fake.commands.hc = (args) => { if (args[0] === "send" || args[0] === "run") sent.push(args.join(" ")); return { code: 0, stdout: JSON.stringify({ address: "t-1" }), stderr: "" }; };
  const stale = structuredClone(v.group), old = structuredClone(all);
  // Bea is taken out elsewhere, and this window hears nothing of it.
  const now = await S.listBots();
  await G.setMembers((await G.listGroups())[0], "Crew", now.filter((b) => b.slug === "ada"), now);
  const bea = () => now.find((b) => b.slug === "bea");
  // Straight to the delivery, with everything as it was: refused, and not moved to its Home Chat.
  await assert.rejects(S.send(old.find((b) => b.slug === "bea"), "the room's history", G.roomChat(stale), {}), /not in this group/);
  await assert.rejects(S.send(await S.readBot("bea"), "the room's history", G.roomChat(stale), {}), /not in this group/);
  // Through the room's own post, with the group as it was.
  await G.post(stale, "@Bea status please", old).catch(() => {});
  await idle();
  assert.deepEqual(sent.filter((x) => /bots[\\/]bea|bot=bea/.test(x)), []);
  // And as the owner types it: the mention is refused before anything is sent.
  v.groups = [structuredClone(stale)]; v.group = v.groups[0];
  v.showRoomBox(cx);
  await idle(); // the room's box is read from disk
  v.roomMsg.set_value("@Bea status please");
  v.roomMsg.fire("change", {}, cx);
  v.postRoom(cx); await idle();
  assert.deepEqual(sent.filter((x) => /bot=bea/.test(x)), []);
  assert.match(m.view(), /Couldn't post|unavailable or ambiguous/);
  assert.ok(bea());
});
