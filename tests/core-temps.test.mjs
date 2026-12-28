// The fake's temp homes are gone after a run, also after one that failed or was killed, and nothing
// it did not make is touched. Every run here has a temp folder of its own, so it sees only its own.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const herdr = new URL("./support/herdr.mjs", import.meta.url);
/** A temp folder for one test's runs, gone when the test is, however it went. */
const sandbox = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-bots-temps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
};
const envFor = (temp) => {
  const env = { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };
  delete env.NODE_TEST_CONTEXT;
  delete env.HB_HOMES;
  return env;
};

/** A node process with the fake loaded, running `code`. `ready` resolves with its first line. */
function start(temp, code) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `const F = await import(${JSON.stringify(herdr.href)});\n${code}`], { env: envFor(temp), stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  const done = new Promise((resolve) => child.on("close", (status) => resolve({ status, out, err })));
  const ready = new Promise((resolve) => {
    child.stdout.on("data", (d) => { out += d; if (out.includes("\n")) resolve(out.split("\n")[0]); });
    done.then(() => resolve(out.split("\n")[0]));
  });
  child.stderr.on("data", (d) => { err += d; });
  return { child, ready, done };
}

test("a run that fails leaves nothing behind", async (t) => {
  const temp = sandbox(t);
  const run = await start(temp, `F.reset(); F.reset(); throw new Error("a failing run");`).done;
  assert.notEqual(run.status, 0);
  assert.deepEqual(readdirSync(temp), []);
});

test("what a killed run left goes with the next run; a running one keeps its homes", async (t) => {
  const temp = sandbox(t);
  const hang = `F.reset(); F.reset(); console.log("up"); setInterval(() => {}, 1000);`;
  const killed = start(temp, hang), running = start(temp, hang);
  t.after(() => { killed.child.kill("SIGKILL"); running.child.kill("SIGKILL"); });
  await Promise.all([killed.ready, running.ready]);
  const before = readdirSync(temp);
  killed.child.kill("SIGKILL");
  await killed.done;
  assert.deepEqual(readdirSync(temp), before, "a killed run can't clean up after itself");
  await start(temp, "F.reset();").done;
  const left = readdirSync(temp);
  assert.ok(left.length > 0 && left.every((n) => n.includes(`-${running.child.pid}-`)), `only the running one's: ${left}`);
  running.child.kill("SIGKILL");
  await running.done;
  await start(temp, "").done;
  assert.deepEqual(readdirSync(temp), []);
});

test("a folder of another machine or container stays, though no process here has its pid, until it is old", async (t) => {
  const temp = sandbox(t);
  const run = start(temp, `F.reset(); console.log("up"); setInterval(() => {}, 1000);`);
  t.after(() => run.child.kill("SIGKILL"));
  await run.ready;
  run.child.kill("SIGKILL");
  await run.done;
  const [dir] = readdirSync(temp), mark = join(temp, dir, "made-by-herdr-bots-tests");
  writeFileSync(mark, readFileSync(mark, "utf8").replace(hostname(), "another-machine"));
  await start(temp, "F.reset();").done;
  assert.deepEqual(readdirSync(temp), [dir]);
  const old = new Date(Date.now() - 2 * 86400e3);
  utimesSync(mark, old, old);
  await start(temp, "F.reset();").done;
  assert.deepEqual(readdirSync(temp), []);
});

test("folders the fake did not make stay, whatever their names", async (t) => {
  const temp = sandbox(t);
  const not = ["herdr-bots-run-999999999-abcdef", "herdr-bots-test-abcdef", "something-else"];
  for (const name of not) mkdirSync(join(temp, name, "home"), { recursive: true });
  writeFileSync(join(temp, not[0], "home", "keep.txt"), "mine");
  await start(temp, "F.reset();").done;
  assert.deepEqual(readdirSync(temp).sort(), [...not].sort());
});

test("a program the mod starts keeps its temp files in the fake home's folder", async (t) => {
  const temp = sandbox(t);
  const run = await start(temp, `F.reset();
    const r = await F.exec(process.execPath, ["-e", "require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'left-')); console.log(require('os').tmpdir())"]);
    console.log(JSON.stringify([r.stdout.trim(), F.fake.temp]));`).done;
  assert.equal(run.status, 0, run.err);
  const [used, home] = JSON.parse(run.out.trim());
  assert.ok(used.replaceAll("\\", "/").startsWith(home.replaceAll("\\", "/")), `${used} is under ${home}`);
  assert.deepEqual(readdirSync(temp), []);
});

test("the runner's shards are together all of the files, each in one", async (t) => {
  const temp = sandbox(t), suite = sandbox(t);
  const here = fileURLToPath(new URL(".", import.meta.url));
  mkdirSync(join(suite, "tests", "support"), { recursive: true });
  for (const name of ["index.js", "support/temps.mjs"]) cpSync(join(here, name), join(suite, "tests", name));
  const all = Array.from({ length: 8 }, (_, i) => `f${i}.test.mjs`);
  for (const name of all) writeFileSync(join(suite, "tests", name), "");
  const run = (shard) => new Promise((resolve) => {
    const child = spawn(process.execPath, [join(suite, "tests", "index.js")], { env: { ...envFor(temp), HB_SHARD: shard }, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (d) => { text += d; });
    child.stderr.on("data", (d) => { text += d; });
    child.on("close", (status) => resolve({ status, ran: [...text.matchAll(/^Running (\S+)/gm)].map((m) => m[1]) }));
  });
  const parts = await Promise.all(["1/3", "2/3", "3/3"].map(run));
  assert.deepEqual(parts.flatMap((p) => p.ran).sort(), all);
  assert.deepEqual(parts.map((p) => p.status), [0, 0, 0]);
  const wrong = await run("4/3");
  assert.deepEqual([wrong.status === 0, wrong.ran], [false, []], "a part that isn't one runs nothing and fails");
});

test("the runner leaves nothing of a file it had to kill", async (t) => {
  const temp = sandbox(t), suite = sandbox(t);
  const here = fileURLToPath(new URL(".", import.meta.url));
  mkdirSync(join(suite, "tests", "support"), { recursive: true });
  mkdirSync(join(suite, "mods"));
  for (const name of ["index.js", "support/herdr.mjs", "support/temps.mjs"]) cpSync(join(here, name), join(suite, "tests", name));
  writeFileSync(join(suite, "tests", "hang.test.mjs"), `import { reset } from ${JSON.stringify(pathToFileURL(join(suite, "tests", "support", "herdr.mjs")).href)};
    reset(); setInterval(() => {}, 1000);`);
  const env = { ...envFor(temp), HB_TEST_LIMIT: "5000" };
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(suite, "tests", "index.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (d) => { text += d; });
    child.stderr.on("data", (d) => { text += d; });
    child.on("close", () => resolve(text));
  });
  assert.match(out, /hang\.test\.mjs was still running after 5 s and was killed/);
  assert.deepEqual(readdirSync(temp), []);
});
