// The tests' temp folders. All a process makes are in one folder of its own, named by its pid and
// marked, so what a killed or failed run left behind can be told from everything else. It goes when
// the process exits; a killed one never gets there, so the next run (and the runner) sweeps it.
// The mark also says where that pid counts: a container or WSL can be on the same temp folder.
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

const PREFIX = "herdr-bots-run-", MARK = "made-by-herdr-bots-tests";
const STALE = 24 * 3600e3; // a folder from elsewhere goes once no run could still be at it
// The system, the machine or container, and on Linux the set of pids.
const HERE = (() => {
  let pids = "";
  try { pids = readlinkSync("/proc/self/ns/pid"); } catch {}
  return `${process.platform} ${hostname()} ${pids}`.trim();
})();

// The mark goes last: a folder that could only be removed in part is still known next time.
function remove(dir) {
  const how = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }; // Windows: a program may still hold it
  try {
    for (const name of readdirSync(dir)) if (name !== MARK) rmSync(join(dir, name), how);
    rmSync(dir, how);
  } catch (e) {
    if (e.code !== "ENOENT") console.error(`A test's temp folder stays: ${dir} (${e.code ?? e.message})`);
  }
}

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };

// Where the runs' folders are made: the temp folder, or what the runner names when it gave TEMP away.
const base = () => process.env.HB_HOMES || tmpdir();

/** Removes the folders of runs that are gone: only those that carry this file's mark. One made elsewhere, only when old. */
export function sweep() {
  for (const name of readdirSync(base())) {
    const pid = name.startsWith(PREFIX) && /^\d+(?=-)/.exec(name.slice(PREFIX.length))?.[0];
    if (!pid) continue;
    let mark, made;
    try {
      const path = join(base(), name, MARK);
      mark = readFileSync(path, "utf8").split("\n");
      made = statSync(path).mtimeMs;
    } catch { continue; }
    if (mark[0] !== pid) continue;
    if (mark[1] === HERE ? !running(Number(pid)) : Date.now() - made > STALE) remove(join(base(), name));
  }
}

let root = null;
/** This process's folder, made on first use. */
export function own() {
  if (root) return root;
  sweep();
  const made = mkdtempSync(join(base(), `${PREFIX}${process.pid}-`));
  writeFileSync(join(made, MARK), `${process.pid}\n${HERE}`);
  // macOS's /var is a link to /private/var, and a program's `pwd` names the latter. Windows may give
  // TEMP by its short 8.3 name (C:/Users/RUNNER~1), which a home folder never has and Git's tools write
  // another way: the long name is used.
  root = process.platform === "win32" ? realpathSync.native(made) : realpathSync(made);
  process.on("exit", () => remove(made));
  return root;
}
