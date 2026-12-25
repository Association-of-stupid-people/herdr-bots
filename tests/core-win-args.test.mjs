// What the mod hands to a program arrives as it is. On Windows the tools are Git's, which read their
// command line over again: an argument with no space in it was taken as a pattern, and `\\` lost one.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, reset, mod } from "./support/harness.mjs";

const W = await mod("bots/win.js");

const folder = () => {
  reset();
  const dir = join(fake.home, "work").replaceAll("\\", "/");
  mkdirSync(dir, { recursive: true });
  // Names a pattern or an @file could pick up in place of what was said.
  for (const name of ["a", "b", "1", "a1", "ab", "xy", "f", "x]", "[", "shot1.png", "report1.pdf"]) writeFileSync(join(dir, name), `OTHER ${name}\n`);
  return dir;
};
const SHOW = 'printf "%s\\0" "$0" "$@"';
const arrived = async (dir, args, zero = "sh") => {
  const r = await W.exec("sh", ["-c", SHOW, zero, ...args], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.split("\0").slice(0, -1);
};
const WORDS = ["", " ", "  x", "x  ", "{a,b}", "a{1..3}", "*", "?", "a*", "[ab]", "a[1]", "x'y", 'q"q', "d$e", "@f", "@a1", "~", "~/x", "a\\b", "a\\\\b", "a\\", "a b\\", 'a\\"b',
  "\\\\server\\share", "C:\\Users\\x y", "#", "%", "!", "&", "a&b|c;d<e>f", "^", "`x`", "don't.md", "shot[1].png", "report(1).pdf", "đề[1].txt", "Đề_cương's{1}", "Đề cương".normalize("NFD"),
  "new\nline", "cr\rx", "-n", "--", "a=b", '"', "'", "\\", "\\ ", '{"at":1,"chat":"home","text":"ok"}', "😀*"];

test("every argument of a script arrives as it is, $0 too", async () => {
  const dir = folder();
  assert.deepEqual(await arrived(dir, WORDS), ["sh", ...WORDS]);
  for (const word of ["x'y", "a[1]", "{a,b}", 'q"q', "\\\\s", "plain", "a b", ""]) {
    assert.deepEqual(await arrived(dir, [word]), ["sh", word], JSON.stringify(word));
    assert.deepEqual(await arrived(dir, ["z"], word), [word, "z"], `$0 ${JSON.stringify(word)}`);
  }
});

test("random arguments arrive as they are", async () => {
  const dir = folder();
  let seed = 5, count = 0;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const ALPHA = [...` \t\n\r\\\\\\""''\`~!@#$%^&*()-_=+[]{}|;:,.<>?ab1xyf`, "é", "đ", "Đ", "ề", "ề".normalize("NFD"), "😀", "\x01", "\x1b", "\x7f"];
  const word = () => Array.from({ length: random(12) }, () => ALPHA[random(ALPHA.length)]).join("");
  for (let round = 0; round < 60; round++) {
    const args = Array.from({ length: 1 + random(10) }, word), zero = random(3) ? "sh" : word() || "sh";
    assert.deepEqual(await arrived(dir, args, zero), [zero, ...args], `round ${round}`);
    count += args.length;
  }
  assert.ok(count > 200);
});

test("a script arrives as it is written", async () => {
  const dir = folder();
  const body = `a\\\\b \\\\\\\\ "q" 'x' \\"y\\" {a,b} * $HOME \\n ~ @f`;
  const r = await W.exec("sh", ["-c", `cat <<'END'\n${body}\nEND`], { cwd: dir });
  assert.equal(r.stdout, `${body}\n`);
});

test("the tools get the file that was named, never another one", async () => {
  const dir = folder();
  const names = ["shot[1].png", "report(1).pdf", "don't.md", "x'y.md", "{a,b}.txt", "d$e.txt", "ca^ret.md", "a@b", "@a1", "~x", "Đề_cương[1].md", "#%!&.txt", "[draft]x.md", "a b's [2].md"];
  for (const name of names) writeFileSync(join(dir, name), `THIS ${name}\n`);
  mkdirSync(join(dir, "out [1]"));
  for (const name of names) {
    const path = `${dir}/${name}`, to = `${dir}/out [1]/${name}`;
    assert.equal((await W.exec("cat", [path])).stdout, `THIS ${name}\n`, `cat ${name}`);
    assert.equal((await W.exec("test", ["-f", path])).code, 0, `test ${name}`);
    assert.equal((await W.exec("cat", [name], { cwd: dir })).stdout, `THIS ${name}\n`, `cat in cwd ${name}`);
    assert.equal((await W.exec("cp", ["--", path, to])).code, 0, `cp ${name}`);
    assert.equal(readFileSync(to, "utf8"), `THIS ${name}\n`);
    assert.equal((await W.exec("mv", ["-f", "--", to, `${to}.moved`])).code, 0, `mv ${name}`);
    assert.equal((await W.exec("rm", ["-f", "--", `${to}.moved`, path])).code, 0, `rm ${name}`);
    assert.ok(!existsSync(path) && !existsSync(`${to}.moved`), `gone ${name}`);
  }
  assert.equal((await W.exec("mkdir", ["-p", `${dir}/app[1]/{x}`])).code, 0);
  assert.ok(existsSync(join(dir, "app[1]", "{x}")));
  assert.equal(readdirSync(dir).filter((n) => n.startsWith("shot") || n.startsWith("report")).join(), "report1.pdf,shot1.png"); // the others are untouched
  assert.equal((await W.exec("test", ["-f", `${dir}/nothing[1]`])).code, 1);
});

test("a line appended to a file is the line that was given", async () => {
  const dir = folder();
  const append = 'printf "%s\\n" "$1" >> "$2"';
  const texts = ["ok", "see you", "open C:\\Users\\x please", "a regex \\\\d+ here", "Đã_xong", "don't", "{a,b}", "*"];
  for (const text of texts) assert.equal((await W.exec("sh", ["-c", append, "sh", JSON.stringify({ at: 1, text }), `${dir}/q.jsonl`])).code, 0);
  assert.deepEqual(readFileSync(join(dir, "q.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).text), texts);
});

test("an ordinary Windows path is handed to its program as before, backslashes and all", { skip: !W.IS_WINDOWS }, async () => {
  const dir = folder();
  writeFileSync(join(dir, "plain.txt"), "THIS\n");
  const path = `${dir}/plain.txt`.replaceAll("/", "\\");
  assert.equal((await W.exec("cat", [path])).stdout, "THIS\n");
  const last = fake.log.exec.at(-1);
  assert.match(last.command, /\/cat\.exe$/);
  assert.deepEqual(last.args, [path]);
  await W.exec("sh", ["-c", 'cat "$1"', "sh", path]);
  assert.deepEqual(fake.log.exec.at(-1).args.slice(2), ["sh", path]);
  // Without quotes a backslash is taken as written, however many.
  let seed = 3;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const ALPHA = [..."\\\\\\\\ab1_./:=,+-"];
  for (let round = 0; round < 20; round++) {
    const args = Array.from({ length: 8 }, () => Array.from({ length: 1 + random(10) }, () => ALPHA[random(ALPHA.length)]).join("")).filter((a) => !a.startsWith("/"));
    assert.deepEqual(await arrived(dir, args), ["sh", ...args], `round ${round}`);
  }
});
