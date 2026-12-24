// `node --test tests/` loads the folder as a module (this file). It runs every *.test.mjs in a
// process of its own, so each file keeps its own fake home and module state, names each as it starts,
// and kills one that takes too long: a test waiting on a dialog would else hold CI for hours.
const { spawn, spawnSync } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { availableParallelism } = require("node:os");
const { join } = require("node:path");

const LIMIT = Number(process.env.HB_TEST_LIMIT) || 120000;
// These stand in for Linux and macOS with shell scripts as programs, which Windows cannot start.
const needsUnix = ["core-desktop.test.mjs", "core-system.test.mjs"];
let files = readdirSync(__dirname, { recursive: true }).filter((f) => f.endsWith(".test.mjs")).sort();
if (process.platform === "win32") {
  console.log(`Not run on Windows (they need a Unix system): ${needsUnix.join(", ")}`);
  files = files.filter((f) => !needsUnix.includes(f));
}
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;

// The whole tree: the programs a test started too.
function kill(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
  else try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}

function run(file) {
  return new Promise((resolve) => {
    console.log(`Running ${file}`);
    let out = "", late = false;
    const child = spawn(process.execPath, ["--test-reporter=spec", join(__dirname, file)], { env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const timer = setTimeout(() => { late = true; kill(child); }, LIMIT);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const done = (code) => {
      clearTimeout(timer);
      process.stdout.write(`\n== ${file}\n${out}`);
      if (late) console.log(`✖ ${file} was still running after ${LIMIT / 1000} s and was killed`);
      resolve({ file, ok: !late && code === 0, out });
    };
    child.on("error", (e) => { out += `${e.message}\n`; done(1); });
    child.on("close", done);
  });
}

(async () => {
  const waiting = [...files], results = [];
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, async () => {
    while (waiting.length) results.push(await run(waiting.shift()));
  }));
  const sum = (word) => results.reduce((n, r) => n + Number(new RegExp(`^ℹ ${word} (\\d+)`, "m").exec(r.out)?.[1] ?? 0), 0);
  // What a file that was killed left behind: it never got to clean up.
  (await import("./support/temps.mjs")).sweep();
  const failed = results.filter((r) => !r.ok).map((r) => r.file);
  console.log(`\nAll files: ${files.length}, tests ${sum("tests")}, pass ${sum("pass")}, fail ${sum("fail")}, skipped ${sum("skipped")}`);
  if (failed.length) console.log(`Failed: ${failed.join(", ")}`);
  process.exitCode = failed.length ? 1 : 0;
})();
