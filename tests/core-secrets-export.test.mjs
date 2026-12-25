// An export hides first and cuts after: whatever `hide` takes out of a whole text is not in the export
// either, wherever the pieces and the cuts fall. The cases are every form of secret, pushed across the
// places where a long text is taken apart.
import test from "node:test";
import assert from "node:assert/strict";
import { fake, reset, mod, makeBot } from "./support/harness.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const H = await mod("bots/history.js"), S = await mod("bots/store.js"), { hide } = await mod("bots/secrets.js");
const V = "Zq7Xw9Kp2Lm4"; // every secret holds it: what of it is left is a leak
const SECRETS = {
  env: `API_KEY=${V}abc`, quoted: `"password": "${V} two words"`, single: `password='${V}, with comma, ${V}'`,
  sk: `sk-${V}efgh5678`, gh: `ghp_${V}abcdefgh1234`, url: `https://user:${V}@host.example/x`, viet: `Mật khẩu là ${V}#`,
  curl: `curl -s -H "A: b" -u admin:${V} https://h`, mysql: `mysql -h db -u root -p${V} app`, sshpass: `sshpass -p ${V} ssh me@h`,
  bearer: `Authorization: Bearer ${V}.abc`, flag: `tool --token ${V}`, flagq: `tool --password "${V}"`, here: `docker login -u me <<< ${V}`,
  echo: `echo ${V} | docker login --password-stdin`, query: `https://h/x?a=1&key=${V}&b=2`, header: `X-API-Key: ${V}`,
  jwt: `eyJ${V}.eyJ${V}.${V}aa`, pem: `-----BEGIN RSA PRIVATE KEY-----\n${`${V}\n`.repeat(60)}-----END RSA PRIVATE KEY-----`,
  curlfar: `curl ${"-H 'a: b' ".repeat(18)}-u me:${V} https://h`, herefar: `docker login ${"--opt x ".repeat(22)}<<< ${V}`,
  echofar: `echo ${V} | ssh h ${"-o a=b ".repeat(24)} docker login --password-stdin`,
  long300: `secret="${`${V} `.repeat(22)}"`, long700: `secret="${`${V} `.repeat(54)}"`, long2000: `password: "${`${V}, `.repeat(140)}"`,
  solid900: `token=${V.repeat(75)}`, escaped: `"token": "ab\\"${V} \\" ${V}"`,
  // Longer than any piece, or than a step shows: with spaces, and with commas only.
  long9000: `password: "${`${V} words `.repeat(470)}"`, commas700: `tool --token ${`${V},`.repeat(55)}`, urlcommas: `https://user:${`${V},`.repeat(60)}@host.example/x`,
  echocommas: `echo ${`${V},`.repeat(60)} | docker login --password-stdin`, spaced: `tool --password ${" ".repeat(600)}${V}`,
};
const FILL = { words: "plain words ", commas: "a,b;c,", solid: "abcdefgh", vi: "chữ thường 😀 " };
const KEY = `-----BEGIN PRIVATE KEY-----\n${"QUJD\n".repeat(1200)}-----END PRIVATE KEY-----\n`;

// A seeded part of all of them: the same ones every run.
let seed = 7919;
const some = (n) => { seed = (seed * 48271) % 2147483647; return seed % n === 0; };
const filled = (w, n) => w.repeat(Math.ceil(n / w.length) + 1).slice(0, n);

const at = "2026-12-01T10:00:00.000Z";
const line = (type, uuid, content) => JSON.stringify({ type, uuid, timestamp: at, message: { role: type, content } });
let sessions = 0;
/** The export of a chat holding `cases`, each said after a line that names it: name -> what follows. */
async function exported(cases) {
  reset();
  const session = `0000000${++sessions}-0000-4000-8000-000000000000`, lines = [];
  cases.forEach(([, , lineOf], i) => lines.push(line("assistant", `m${i}`, [{ type: "text", text: `@@${i}@@` }]), ...lineOf(i)));
  await makeBot("scout");
  await S.saveMeta((await S.listBots())[0], { session });
  const dir = join(fake.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${session}.jsonl`), `${lines.join("\n")}\n`);
  const { markdown, cut } = await H.markdown((await S.listBots())[0], "home", { commands: true, pause: async () => {} });
  assert.equal(cut, false);
  const parts = markdown.split(/@@(\d+)@@/);
  return Object.fromEntries(cases.map(([name], i) => [name, parts[parts.indexOf(String(i)) + 1]]));
}
const said = (text) => (i) => [line("assistant", `a${i}`, [{ type: "text", text }])];
const ran = (input, output) => (i) => [line("assistant", `a${i}`, [{ type: "tool_use", id: `t${i}`, name: "Bash", input }]),
  line("user", `r${i}`, [{ type: "tool_result", tool_use_id: `t${i}`, content: output }])];

// [name, the text `hide` judges, the session lines]
function messages() {
  const out = [];
  for (const [n, s] of Object.entries(SECRETS)) for (const [f, w] of Object.entries(FILL)) {
    const step = s.length > 200 ? 61 : 3;
    for (let off = -Math.min(s.length, 2400) - 4; off <= 6; off += step) {
      if (!some(12)) continue;
      const head = `${filled(w, 4096 + off)}${f === "solid" ? " " : ""}${s}`;
      for (const [after, text] of [["spaced", `${head} ${filled(w, 1200)}`], ["run", `${head}${"x".repeat(1200)}`]]) if (after === "spaced" || some(3)) out.push([`message ${f} ${n} ${off} ${after}`, text, said(text)]);
    }
  }
  return out;
}
function steps() {
  const out = [];
  for (const [n, s] of Object.entries(SECRETS)) for (const pem of [0, 1]) for (const f of ["words", "solid"]) {
    const step = s.length > 200 ? 61 : 6;
    for (let back = 0; back <= Math.min(s.length, 700) + 4; back += step) {
      if (!some(10)) continue;
      const head = pem ? KEY : "", text = `${head}${filled(FILL[f], 8000 - back - head.length)} ${s} ${"tail ".repeat(200)}`;
      out.push([`output pem${pem} ${f} ${n} ${back}`, text, ran({ command: "x" }, text)]);
      if (some(2)) out.push([`command pem${pem} ${f} ${n} ${back}`, text, ran({ command: text }, "done")]);
      if (some(2)) out.push([`input pem${pem} ${f} ${n} ${back}`, text, ran({ file_path: "D:/a", content: text, new_string: s }, "done")]);
    }
    // And right at the start of what is shown.
    const text = `${pem ? KEY : ""}${s} ${"tail ".repeat(200)}`;
    out.push([`output head pem${pem} ${f} ${n}`, text, ran({ command: "x" }, text)]);
  }
  return out;
}

/** The names of the cases where `hide` leaves nothing of the secret and the export does. */
async function leaks(cases) {
  const out = [];
  let batch = [], size = 0;
  const run = async () => {
    if (!batch.length) return;
    const got = await exported(batch);
    for (const [name, text] of batch) {
      assert.ok(got[name] != null, `${name} is not in the export`);
      if (!hide(text).includes(V) && got[name].includes(V.slice(0, 8))) out.push(name);
    }
    batch = []; size = 0;
  };
  for (const c of cases) {
    const bytes = Buffer.byteLength(c[2](0).join("\n"));
    if (size + bytes > 2.5e6) await run();
    batch.push(c); size += bytes;
  }
  await run();
  return out;
}

for (const [what, cases] of [["a message", messages], ["a step's command, input and output", steps]])
  test(`nothing that is hidden in one go shows in ${what} of an export`, async (t) => {
    const all = cases();
    const found = await leaks(all);
    t.diagnostic(`${all.length} cases`);
    assert.deepEqual(found.slice(0, 12), [], `${found.length} of ${all.length}`);
  });
