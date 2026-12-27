// Temporary (removed before this branch is merged): where a search of a 100 MB conversation spends its time.
import { appendFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fake, reset, mod, makeBot } from "../../tests/support/harness.mjs";

const H = await mod("bots/history.js"), S = await mod("bots/store.js");
reset();
const id = "00000000-0000-4000-8000-000000000001", uid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const line = (type, n, content) => JSON.stringify({ type, uuid: uid(n), sessionId: id, timestamp: "2026-12-01T10:00:00.000Z", message: { role: type, content } });
await makeBot("scout", { chats: [{ id: "c1", title: "Chat", session: id }] });
const dir = join(fake.home, ".claude", "projects", "D--bots-scout");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${id}.jsonl`);
const block = [];
for (let i = 0; i < 200; i++) block.push(line("user", 3, [{ type: "tool_result", content: "z".repeat(5000) }]), line("assistant", 4, [{ type: "text", text: "filler " + "lorem ipsum ".repeat(20) }]));
const text = block.join("\n") + "\n";
appendFileSync(file, line("assistant", 2, [{ type: "text", text: "kim cương ở đầu" }]) + "\n");
for (let size = 0; size < 100e6; size += text.length) appendFileSync(file, text);
const [b] = await S.listBots();
for (const q of ["kim cuong", "lorem ipsum kim"]) {
  const from = fake.log.exec.length, t = Date.now();
  const found = await H.search(b, q);
  console.log(q, "search", Date.now() - t, "ms, partial", found.partial);
}
const scan = fake.log.exec.filter((x) => String(x.args[1]).includes("LC_ALL=C exec awk")).at(-1);
const run = (name, script, ...args) => {
  const t = Date.now();
  const r = spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  console.log(name.padEnd(34), Date.now() - t, "ms, status", r.status, String(r.stderr).slice(0, 200), "out", String(r.stdout).length);
};
const [, , , patterns, keep] = scan.args;
run("the scan as it is", scan.args[1], patterns, keep, file);
run("awk: read only", "LC_ALL=C awk 'END{print NR}' \"$1\"", file);
run("awk: the three index() skips", "LC_ALL=C awk 'index($0,\"\\\"type\\\":\\\"api-request\") || index($0,\"\\\"type\\\":\\\"tool_result\\\"\"){next} {n++} END{print n}' \"$1\"", file);
run("grep -v -F skips only", "LC_ALL=C grep -v -F -e '\"type\":\"api-request' -e '\"type\":\"tool_result\"' \"$1\" | wc -l", file);
run("grep -v -F, then the scan", scan.args[1].replace("' \"$@\"", "'") .replace("LC_ALL=C exec awk", "f=$3; LC_ALL=C grep -v -F -e '\"type\":\"api-request' -e '\"type\":\"tool_result\"' \"$f\" | LC_ALL=C awk") + " \"$1\" \"$2\" -", patterns, keep, file);
