// `node --test tests/` loads the folder as a module (this file). It runs every *.test.mjs in a
// runner of its own, so each file keeps its own process, fake home and module state.
const { spawnSync } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { join } = require("node:path");

// These stand in for Linux and macOS with shell scripts as programs, which Windows cannot start.
const needsUnix = ["core-desktop.test.mjs", "core-system.test.mjs"];
let found = readdirSync(__dirname, { recursive: true }).filter((f) => f.endsWith(".test.mjs"));
if (process.platform === "win32") {
  console.log(`Not run on Windows (they need a Unix system): ${needsUnix.join(", ")}`);
  found = found.filter((f) => !needsUnix.includes(f));
}
const files = found.map((f) => join(__dirname, f));
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const r = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", env });
process.exitCode = r.status ?? 1;
