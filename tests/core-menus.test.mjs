// menus.js and fileindex.js: what "@" and "/" offer, in which order, and what picking puts in the box.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";

const M = await mod("bots/menus.js");
const F = await mod("bots/fileindex.js");
const W = await mod("bots/win.js");
const S = await mod("bots/store.js");

const put = (root, path, content = "") => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); };
const slashed = (p) => p.replaceAll("\\", "/");

test("what the text before the caret asks for", () => {
  assert.deepEqual(M.triggerOf("/comp"), { kind: "command", query: "comp", start: 0 });
  assert.deepEqual(M.triggerOf("/"), { kind: "command", query: "", start: 0 });
  assert.deepEqual(M.triggerOf("use /dee"), { kind: "skill", query: "dee", start: 4 });
  assert.deepEqual(M.triggerOf("see @src/ap"), { kind: "mention", query: "src/ap", start: 4 });
  assert.deepEqual(M.triggerOf("@"), { kind: "mention", query: "", start: 0 });
  assert.deepEqual(M.triggerOf("line\n@a"), { kind: "mention", query: "a", start: 5 });
  for (const not of ["mail a@b.com", "path a/b", "@done now", "/tmp/x is full", "plain words", ""]) assert.equal(M.triggerOf(not), null, not);
});

test("picking puts the entry where the trigger began, with one space after", () => {
  const text = "see @ap and more", t = M.triggerOf("see @ap");
  assert.deepEqual(M.apply(text, t, { insert: "@src/app.js" }, 7), { text: "see @src/app.js and more", caret: 16 });
  assert.deepEqual(M.apply("/co", M.triggerOf("/co"), { insert: "/compact" }), { text: "/compact ", caret: 9 });
});

test("the order: the same, then the start, a word's start, inside, the letters; the name before the rest", () => {
  const list = ["a-test", "latest", "test", "tests", "t-e-s-t", "nothing"].map((label) => ({ label, detail: "" }));
  assert.deepEqual(M.rank(list, "test").map((e) => e.label), ["test", "tests", "a-test", "latest", "t-e-s-t"]);
  assert.deepEqual(M.rank([{ label: "x", detail: "deploy it" }, { label: "redeploy", detail: "" }], "deploy").map((e) => e.label), ["redeploy", "x"]);
  assert.equal(M.rank(list, "", undefined, 3).length, 3);
});

test("/ offers the bot's and the person's skills and commands, then the agent's own", async () => {
  reset();
  await makeBot("scout");
  const [b] = await S.listBots();
  put(b.home, ".claude/skills/deploy/SKILL.md", "---\nname: deploy\ndescription: \"Ship it to the server\"\n---\n# Deploy\ndescription: not this\n");
  put(b.home, ".claude/commands/git/pr.md", "Open a pull request\n");
  put(fake.home, ".claude/skills/deploy/SKILL.md", "---\ndescription: the person's own\n---\n");
  put(fake.home, ".claude/skills/review/SKILL.md", "---\ndescription: Look over a change\n---\n");
  const entries = await M.slashEntries(b, "claude");
  const mine = entries.filter((e) => e.source !== "built-in");
  assert.deepEqual(mine.map((e) => [e.label, e.kind, e.detail, e.source]), [["/deploy", "skill", "Ship it to the server", "bot"], ["/git:pr", "command", "", "bot"], ["/review", "skill", "Look over a change", "yours"]]);
  assert.ok(entries.find((e) => e.label === "/compact"));
  assert.equal(entries.find((e) => e.label === "/model").screen, true);
  assert.equal(M.slashMatches(entries, M.triggerOf("/dep"))[0].label, "/deploy");
  assert.deepEqual(M.slashMatches(entries, M.triggerOf("then /re")).map((e) => e.label), ["/review", "/deploy"]); // further on: skills only ("re" is in deploy's "server")
  assert.deepEqual(await M.slashEntries(b, "screen-agent"), []);
});

test("@ finds files and folders of a git project, without .git and what it ignores", async () => {
  reset();
  const root = slashed(join(fake.temp, "my project"));
  put(root, ".gitignore", "build/\n*.log\n");
  for (const p of ["src/app.js", "src/lib/happy.js", "docs/Ghi chú.md", "build/app.js", "x.log", "app.md", "a/b/c/app.js"]) put(root, p);
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "add", "src"]);
  const index = F.createFileIndex();
  await index.refresh(root);
  const find = async (q) => (await index.search([root], q)).entries.map((e) => e.rel);
  assert.deepEqual(await find("app.js"), ["a/b/c/app.js", "src/app.js", "src/lib/happy.js"]); // the untracked one is new work, so first; its letters last
  assert.deepEqual(await find("app"), ["app.md", "a/b/c/app.js", "src/app.js", "src/lib/happy.js"]);
  assert.deepEqual(await find("lib"), ["src/lib/", "src/lib/happy.js"]);
  assert.deepEqual(await find("chú"), ["docs/Ghi chú.md"]);
  assert.deepEqual(await find("slhp"), ["src/lib/happy.js"]); // the letters, along the path
  assert.deepEqual(await find("log"), []);
  assert.deepEqual(await find("HEAD"), []);
  assert.ok((await find("")).includes("src/"));
  assert.deepEqual(await find("$(echo x) \"' \\"), []); // words, never a script
  for (const odd of ["[", "(a", "a{2", "*", "+?", "^$", "-v"]) assert.deepEqual(await find(odd), [], odd); // nor a pattern
  const [hit] = (await index.search([root], "happy")).entries;
  assert.deepEqual([hit.path, hit.dir], [`${root}/src/lib/happy.js`, false]);
});

test("@ in a folder that is no git project leaves out the generated folders, and follows changes", async () => {
  reset();
  const root = slashed(join(fake.temp, "plain")), other = slashed(join(fake.temp, "other"));
  for (const p of ["notes.txt", "node_modules/notes.js", ".git/notes", "sub/more notes.txt"]) put(root, p);
  put(other, "notes-2.txt");
  let at = 1;
  const index = F.createFileIndex({ now: () => at });
  const early = await index.search([root, other], "notes");
  assert.deepEqual([early.entries, early.loading], [[], true]); // it doesn't wait for the list
  await Promise.all([index.refresh(root), index.refresh(other)]);
  assert.deepEqual((await index.search([root, other], "notes")).entries.map((e) => [e.root === root, e.rel]), [[true, "notes.txt"], [false, "notes-2.txt"], [true, "sub/more notes.txt"]]);
  put(root, "new-notes.md");
  assert.equal((await index.search([root], "new-notes")).entries.length, 0);
  at = F.TTL + 2;
  await index.search([root], "new-notes"); // the old list answers, a new one is made
  await index.refresh(root);
  assert.equal((await index.search([root], "new-notes")).entries.length, 1);
  rmSync(join(fake.temp, "gone"), { recursive: true, force: true });
  const gone = slashed(join(fake.temp, "gone"));
  await index.refresh(gone);
  assert.equal((await index.search([gone], "x")).failed, true);
});

test("the @ list: bots, chats and items before files, named as the bot would name them", () => {
  const b = { slug: "scout", home: "C:/bots/scout" };
  const files = [{ root: "C:/bots/scout", rel: "notes.md", dir: false, path: "C:/bots/scout/notes.md" }, { root: "D:/My Work", rel: "a b/", dir: true, path: "D:/My Work/a b" }];
  const all = M.mentions(M.triggerOf("@"), { b, bots: [{ slug: "scout", name: "Scout" }, { slug: "clerk", name: "Clerk" }], items: [{ n: 3, title: "Ship", status: "working" }], chats: [{ id: "home", title: "Home Chat" }, { id: "c1", title: "Plans [old]" }], chat: "home", files });
  assert.deepEqual(all.map((e) => [e.kind, e.insert]), [["bot", "@Clerk"], ["chat", "[chat: Plans old]"], ["item", "#3"], ["file", "@notes.md"], ["folder", "@\"D:/My Work/a b/\""]]);
  assert.deepEqual(M.mentions(M.triggerOf("@cle"), { b, bots: [{ slug: "clerk", name: "Clerk" }], items: [{ n: 3, title: "Ship", status: "done" }] }).map((e) => e.label), ["Clerk"]);
});

test("while a search runs, only the newest question waits", async () => {
  const asked = [], gates = [];
  const search = M.latest((q) => new Promise((done) => { asked.push(q); gates.push(() => done(`r:${q}`)); }));
  const first = search("a"), second = search("ab"), third = search("abc");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, ["abc"]); // the earlier ones were out of date before they could start
  gates[0]();
  assert.deepEqual(await Promise.all([first, second, third]), [null, null, "r:abc"]);
  const failing = M.latest(async () => { throw new Error("no"); });
  await assert.rejects(failing(), /no/);
  await assert.rejects(failing(), /no/);
});

test("timing: @ on 50,000 files", async (t) => {
  reset();
  const root = slashed(join(fake.temp, "big"));
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["init", "-q", root]);
  // The files are only in git's index: listing them is what is measured, not making them.
  const blob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], { input: "" }).toString().trim();
  const dirs = ["core", "ui", "api", "store", "test"];
  let index50 = "";
  for (let i = 0; i < 50000; i++) index50 += `100644 ${blob}\tpackages/pkg-${i % 200}/src/${dirs[i % 5]}/component-${i}.ts\n`;
  execFileSync("git", ["-C", root, "update-index", "--index-info"], { input: index50, maxBuffer: 1 << 26 });
  // Without this they would count as deleted.
  execFileSync("git", ["-C", root, "update-index", "--skip-worktree", "--stdin"], { input: index50.replace(/^.*\t/gm, ""), maxBuffer: 1 << 26 });
  const index = F.createFileIndex();
  let at = performance.now();
  await index.refresh(root);
  const listed = performance.now() - at;
  const times = [];
  for (const [query, first] of [["component-49999", "component-49999.ts"], ["comp", null], ["pkg-7/src", null], ["cmpnt1234", null], ["zzzz", undefined]]) {
    at = performance.now();
    const r = await index.search([root], query);
    times.push(`"${query}" ${(performance.now() - at).toFixed(0)} ms`);
    if (first) assert.ok(r.entries[0].rel.endsWith(first), r.entries[0].rel);
    if (first === undefined) assert.equal(r.entries.length, 0); else assert.ok(r.entries.length > 0 && r.entries.length <= 50, `${query}: ${r.entries.length}`);
    assert.ok(performance.now() - at < 5000, query);
  }
  // What the script itself does for a keystroke: the trigger, and the order of the 50 it got back.
  const found = (await index.search([root], "comp")).entries;
  at = performance.now();
  for (let i = 0; i < 100; i++) M.mentions(M.triggerOf("see @comp"), { b: { slug: "s", home: "/h" }, files: found });
  const ui = (performance.now() - at) / 100;
  t.diagnostic(`listing ${listed.toFixed(0)} ms (once a minute, off the UI thread); searches: ${times.join(", ")}; in script per keystroke ${ui.toFixed(2)} ms`);
});

// ---- review 3a ----

const inGit = (name, paths) => {
  const root = slashed(join(fake.temp, name));
  for (const p of paths) put(root, p);
  execFileSync("git", ["init", "-q", root]);
  return root;
};
const git = (root, ...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { stdio: "pipe" });

test("F5: what is inserted gives Claude Code the file (forms checked against 2.1.358)", () => {
  const b = { slug: "s", home: "C:/bot" };
  const insert = (rel, root = "C:/bot", dir = false) => M.fileEntry(b, { root, rel, dir, path: `${root}/${rel.replace(/\/$/, "")}` }).insert;
  assert.equal(insert("src/app.js"), "@src/app.js");
  assert.equal(insert("Đề-cương.txt"), "@Đề-cương.txt");
  for (const rel of ["my app/view model.txt", "u[final].txt", "it's (draft).txt", "Đề cương.txt", "b,c;.txt", "x@y.txt"]) assert.equal(insert(rel), `@"${rel}"`, rel);
  assert.equal(insert("out side.txt", "D:/other"), '@"D:/other/out side.txt"');
  assert.equal(insert("notes.txt", "D:/other"), '@"D:/other/notes.txt"');
  assert.equal(insert("my folder/", "C:/bot", true), '@"my folder/"');
  // "#" is read as a line anchor, and a quote cannot be quoted: Claude reads these itself.
  assert.equal(insert("C# notes.txt"), "[File: C# notes.txt]");
  assert.equal(insert('say "hi".txt'), '[File: say "hi".txt]');
});

const NAMES = ["Báo cáo tháng 12.docx", "Đề cương.md", "Hợp đồng/Phụ lục.pdf", "Tài liệu/ghi-chú.txt", "Tổng kết.md".normalize("NFD"), "src/main.js"];

test("F6: accents and case don't matter in either direction, composed or decomposed; đ is d", async () => {
  reset();
  const root = inGit("du an", NAMES);
  const index = F.createFileIndex();
  await index.refresh(root);
  const first = async (q) => (await index.search([root], q)).entries[0]?.rel;
  for (const [q, want] of [["bao", NAMES[0]], ["Báo", NAMES[0]], ["BÁO", NAMES[0]], ["báo".normalize("NFD"), NAMES[0]], ["đề", NAMES[1]], ["Đề", NAMES[1]], ["DE", NAMES[1]], ["de cuong", NAMES[1]],
    ["hop", "Hợp đồng/"], ["hợp", "Hợp đồng/"], ["phu", NAMES[2]], ["ghi-chu", NAMES[3]], ["ghi-chú", NAMES[3]], ["tong ket", NAMES[4]], ["Tổng", NAMES[4]], ["tài liệu/ghi", NAMES[3]]]) {
    const got = await first(q);
    // On a mac git names a decomposed file composed (core.precomposeunicode), and the disk opens it by
    // either name. Elsewhere only the file's own bytes open it.
    if (process.platform === "darwin") assert.ok(got.normalize() === want.normalize() && existsSync(join(root, got)), `${q}: ${got}`);
    else assert.equal(got, want, q);
  }
  // Accents typed: the names that have just those come first.
  for (const p of ["de.txt", "dề.txt", "đề.txt", "Đề.log"]) put(root, p);
  await index.refresh(root, { force: true });
  const top = async (q, n) => (await index.search([root], q)).entries.slice(0, n).map((e) => e.rel).sort();
  assert.deepEqual(await top("đề", 2), ["Đề.log", "đề.txt"]);
  assert.deepEqual(await top("dề", 1), ["dề.txt"]);
  assert.equal((await index.search([root], "de")).entries.filter((e) => /^.{1,2}[ềe]\./.test(e.rel)).length, 4);
  // And in what the script itself ranks.
  const bots = M.botEntries([{ slug: "dat", name: "Đạt" }, { slug: "tro-ly", name: "Trợ lý" }, { slug: "x", name: "Dat" }]);
  assert.deepEqual(M.rank(bots, "dat").map((e) => e.label), ["Đạt", "Dat"]);
  assert.equal(M.rank(bots, "Đạt")[0].label, "Đạt");
  assert.equal(M.rank(bots, "tro ly")[0].label, "Trợ lý");
});

test("F7: the exact name first, then a start, a word's start, the rest; recent files break ties", async () => {
  reset();
  const root = inGit("ranks", ["src/main.js", "chart.js", "zz/lib/util.js", "a/util.js"]);
  git(root, "add", "-A"); git(root, "commit", "-qm", "one");
  const index = F.createFileIndex();
  await index.refresh(root);
  const b = { slug: "s", home: root };
  const at = async (q, more) => M.mentions(M.triggerOf(`@${q}`), { b, files: (await index.search([root], q)).entries, ...more });
  const items = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, title: `Make the deployment plan again and notify the team (${i})`, status: "working" }));
  assert.equal((await at("main", { items }))[0].detail, "src/main.js");
  const chats = Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, title: `Topic ${i}` }));
  const cha = await at("cha", { chats });
  assert.equal(cha[0].label, "chart.js");
  assert.deepEqual(cha.filter((e) => e.kind === "chat"), []); // "chat" is what each is, not its name
  const order = async (more) => (await at("util", more)).filter((e) => e.kind === "file").map((e) => e.detail);
  assert.deepEqual(await order(), ["a/util.js", "zz/lib/util.js"]);
  put(root, "zz/lib/util.js", "changed");
  await index.refresh(root, { force: true });
  assert.deepEqual(await order(), ["zz/lib/util.js", "a/util.js"]);
  assert.deepEqual(await order({ recent: [`${root}/a/util.js`] }), ["a/util.js", "zz/lib/util.js"]);
  // A bot whose name is that of a file: at the same strength the recent file goes first, else the bot.
  const bots = [{ slug: "u", name: "util" }];
  assert.deepEqual((await at("util", { bots })).slice(0, 2).map((e) => e.kind), ["bot", "file"]);
  assert.deepEqual((await at("util", { bots, recent: [`${root}/a/util.js`] })).slice(0, 2).map((e) => e.kind), ["file", "bot"]);
});

test("F10: files of nested repositories and submodules are listed, each once, and deleted ones are not", async () => {
  reset();
  const root = inGit("outer", ["top.txt", "gone.txt", "vendor/lib/inner-file.js", "vendor/sub/sub-file.js", "vendor/sub/deep/er/deep-file.js"]);
  for (const nested of ["vendor/lib", "vendor/sub", "vendor/sub/deep/er"]) execFileSync("git", ["init", "-q", join(root, nested)]);
  git(join(root, "vendor/sub"), "add", "sub-file.js"); git(join(root, "vendor/sub"), "commit", "-qm", "sub");
  git(root, "add", "gone.txt", "vendor/sub"); // vendor/sub as a gitlink
  rmSync(join(root, "gone.txt"));
  const index = F.createFileIndex();
  await index.refresh(root);
  const all = (await index.search([root], "")).entries.map((e) => e.rel).sort();
  assert.deepEqual(all, ["top.txt", "vendor/", "vendor/lib/", "vendor/lib/inner-file.js", "vendor/sub/", "vendor/sub/deep/", "vendor/sub/deep/er/", "vendor/sub/deep/er/deep-file.js", "vendor/sub/sub-file.js"]);
});

test("a listing that takes too long is ended with what it started, and leaves nothing behind", async () => {
  reset();
  const root = join(fake.home, "slow");
  mkdirSync(root, { recursive: true });
  // A git that never answers, and writes down who it is.
  writeFileSync(join(fake.bin, "git"), '#!/bin/sh\necho $$ > "$HOME/git.pid"\nexec sleep 600\n', { mode: 0o755 });
  // The limit covers starting git too. Where a busy machine needed all of it for that, there is nothing
  // to look at yet: again, with a longer one.
  const mark = join(fake.home, "git.pid"), written = () => existsSync(mark) && readFileSync(mark, "utf8").trim();
  let index;
  for (const limit of [2, 10, 60]) {
    index = F.createFileIndex({ limit });
    const from = Date.now();
    await index.refresh(root);
    assert.ok(Date.now() - from < (limit + 60) * 1000, `${Date.now() - from} ms`);
    if (written()) break;
  }
  assert.equal((await index.search([root], "a")).failed, true);
  const pid = written();
  assert.match(pid, /^\d+$/);
  await new Promise((r) => setTimeout(r, 500));
  assert.notEqual((await W.exec("sh", ["-c", 'kill -0 "$1" 2>/dev/null', "sh", pid])).code, 0, "what it started still runs");
  const left = readdirSync(join(fake.home, ".herdr", "bots-state", "files"));
  assert.deepEqual(left.filter((n) => /\.(new|paths|all|in)$|\.\d+\.\d+$/.test(n)), []);
  rmSync(join(fake.bin, "git"));
});
