// Puts the gallery of the find, automation and chat screens into a THROWAWAY Herdr app home, never
// the person's own.
//   node tests/gallery/screens-setup.mjs <app home> [--page find|auto|chats|time] [--rows …]
//        [--dark] [--zoom 1.25] [--width 340] [--kit <mods/bots of another checkout, for its kit.js>]
// --page live --rows find|auto|chats: the screens on the real modules, with a bot and 500 chats written
// into <app home>/../home, which must be the app's HOME. --page open: the same, behind a button that
// opens it in a real overlay.
// Then start herdr-app with HERDR_APP_HOME=<app home> (and its own HOME and HC_SESSION) and take
// `herdr-app shot`. Running it again with another page or theme applies live.
import { cpSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, "..", "..");
const [homeArg, ...flags] = process.argv.slice(2);
const flag = (name, fallback) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : fallback);
if (!homeArg) { console.error("usage: node tests/gallery/screens-setup.mjs <app home> [--page find] [--rows typed] [--dark]"); process.exit(2); }
const app = resolve(homeArg);
if (!/scratch|tmp|temp/i.test(app) || app.toLowerCase() === join(homedir(), ".config", "herdr-app").toLowerCase()) {
  console.error(`${app} doesn't look like a throwaway app home (its path should name a temporary folder).`);
  process.exit(2);
}
const put = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2)); };

const mod = `${app}/mods/bots-screens`;
rmSync(mod, { recursive: true, force: true });
cpSync(join(repo, "mods", "bots"), mod, { recursive: true });
cpSync(join(here, "screens.js"), `${mod}/main.js`);
cpSync(join(here, "screens-live.js"), `${mod}/screens-live.js`);
if (flag("--kit")) for (const f of ["kit.js", "color.js"]) cpSync(join(resolve(flag("--kit")), f), `${mod}/${f}`);
// The icons are asked for by their path under mods/bots.
cpSync(join(repo, "mods", "bots", "icons"), `${app}/mods/bots/icons`, { recursive: true });
put(`${mod}/mod.json`, { place: "none", title: "Screens gallery" });

const props = { page: flag("--page", "find"), rows: flag("--rows", "") };
const block = (id, more) => ({ id, type: "block", content: { mod: "bots-screens", props: { ...props, block: id } }, ...more });
put(`${app}/layouts/gallery.json`, { id: "root", type: "row", divider: { width: 1, color: "border" }, children: [block("narrow", { size: { px: Number(flag("--width", 340)) } }), block("wide", { size: { weight: 1 } })] });
put(`${app}/shared.json`, { "frame.welcomed": "skipped", layout: "gallery" });
put(`${app}/settings.json`, { appearance: flags.includes("--dark") ? "dark" : "light", zoom: Number(flag("--zoom", 1)) });
if (props.page === "live" || props.page === "open") fixtures(join(app, "..", "home"));
console.log(`screens gallery: ${props.page} ${props.rows}, ${flags.includes("--dark") ? "dark" : "light"} in ${app}`);

// A bot with 500 chats that were talked in, four automations with runs, and a few more bots.
function fixtures(home) {
  const bots = join(home, ".herdr", "bots"), sessions = join(home, ".claude", "projects", "D--bots-scout");
  rmSync(bots, { recursive: true, force: true });
  rmSync(sessions, { recursive: true, force: true });
  mkdirSync(sessions, { recursive: true });
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const uid = (c, n) => `11111111-${String(c).padStart(4, "0")}-4111-8111-${String(n).padStart(12, "0")}`;
  const now = Date.now(), pad = "x".repeat(3000);
  const chats = [];
  for (let i = 1; i < 500; i++) {
    const topic = i % 97 === 3 ? "Kế hoạch phát hành" : ["Sửa lỗi đăng nhập", "Đối soát công nợ", "Release notes", "Dọn nhánh cũ"][i % 4];
    chats.push({ id: `c${i}`, title: `${topic} ${i}`, session: id(i), created: "2026-11-01T00:00:00" });
  }
  [{ id: "home", session: id(500) }, ...chats].forEach((c, i) => {
    const at = now - i * 1800000, stamp = new Date(at).toISOString();
    const say = (n, role, content) => JSON.stringify({ parentUuid: n > 1 ? uid(i, n - 1) : null, type: role, uuid: uid(i, n), sessionId: c.session, timestamp: stamp, message: { role, content } });
    const lines = [say(1, "user", i % 7 === 0 ? "Cho tôi xem kế hoạch của tuần này" : "Kiểm tra giúp tôi"), say(2, "assistant", [{ type: "text", text: `Đã xong việc số ${i}. Ồ Ẵ Ự Ễ gỹ ngưỡng Đặng Quỳnh.` }]),
      say(3, "user", [{ type: "tool_result", content: pad.repeat(10) }]), say(4, "user", "Cảm ơn")];
    const path = join(sessions, `${c.session}.jsonl`);
    writeFileSync(path, lines.join("\n") + "\n");
    utimesSync(path, at / 1000, at / 1000);
  });
  const bot = (slug, name, meta) => {
    put(join(bots, slug, "bot.json"), { name, agent: "claude", created: "2026-01-01T00:00:00", ...meta });
    put(join(bots, slug, "SOUL.md"), `# ${name}\n`);
    put(join(bots, slug, "MEMORY.md"), "# Memory\n");
    mkdirSync(join(bots, slug, "items"), { recursive: true });
  };
  bot("scout", "Scout", { session: id(500), chats });
  bot("clerk", "Thư ký Đặng Quỳnh", { chats: [{ id: "c1", title: "Kế hoạch phát hành thứ Bảy" }] });
  bot("ketoan", "Kế toán", {});
  put(join(bots, "scout", "items", "12.json"), { title: "Sửa lỗi chuyển hướng sau khi đăng xuất", status: "needs_you" });
  const auto = (file, data) => put(join(bots, "scout", "automations", file), data);
  auto("bao-cao-sang.json", { name: "Báo cáo sáng", cron: "30 9 * * 1-5", prompt: "Đọc thư và viết báo cáo.", enabled: true });
  auto("don-dep.json", { name: "Dọn dẹp thứ Sáu", cron: "0 17 * * 5", prompt: "Kiểm tra các nhánh cũ.", enabled: false });
  auto("ping.json", { name: "Ping", cron: "*/15 * * * *", prompt: "ping", enabled: true });
  const state = join(home, ".herdr", "bots-state", "scout");
  rmSync(state, { recursive: true, force: true });
  put(join(state, "run-history.jsonl"), [{ at: now - 73 * 3600000, name: "Báo cáo sáng", outcome: "skipped", note: "Scout is paused, so Herdr skipped this run." },
    { at: now - 49 * 3600000, name: "Báo cáo sáng", outcome: "completed", note: "Đã gửi báo cáo.", session: id(1), took: 185000 },
    { at: now - 25 * 3600000, name: "Báo cáo sáng", outcome: "failed", note: "Không đăng nhập được vào hộp thư.", session: id(2), took: 42000 }].map((r) => JSON.stringify(r)).join("\n") + "\n");
}
