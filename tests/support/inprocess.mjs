// The programs a start runs, answered in this process. A real one costs about 70 ms on Windows, and a
// test that repeats a start once for each of them runs thousands. A script not known here runs for real.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { PASS } from "./herdr.mjs";

const said = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
const attempt = (fn) => { try { fn(); return said(); } catch { return said("", 1); } };
const isDir = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
/** The folders in `dir` that hold `file`, in order. */
const holding = (dir, file) => names(dir).sort().filter((d) => existsSync(join(dir, d, file)));

// Each by the words its script opens with (after the PATH that win.js puts first).
const SCRIPTS = [
  ["r=${1% }", () => said()], // replies left over from before: a new home has none
  ['if [ -e "$1" ]; then ls "$1"', ([dir]) => said(holding(dir, "bot.json").map((d) => `${d}\n`).join(""))],
  ['mkdir -p "$1"\n[ -d "$2" ]', ([dir, lock, mine]) => { // the lock: none here is old enough to be taken off
    mkdirSync(dir, { recursive: true });
    const taken = attempt(() => mkdirSync(lock));
    if (taken.code === 0) mkdirSync(mine);
    return taken;
  }],
  ['rmdir "$1" 2>/dev/null && rmdir "$2"', ([mine, lock]) => attempt(() => { rmdirSync(mine); rmdirSync(lock); })], // the lock, let go
  ['ls "$HOME"/.claude/projects/', ([id], home) => {
    const root = join(home, ".claude", "projects"), dir = names(root).find((d) => existsSync(join(root, d, `${id}.jsonl`)));
    return said(dir ? `${join(root, dir, `${id}.jsonl`).replaceAll("\\", "/")}\n` : "");
  }],
  ['wc -c < "$1"', ([path]) => (existsSync(path) ? said(`${statSync(path).size}\n`) : said("", 1))],
  ["n=$#; for d do [ -d", (dirs) => said(dirs.filter(isDir).flatMap((d) => names(d).filter((f) => f.endsWith(".json")).map((f) => `${Math.floor(statSync(join(d, f)).mtimeMs / 1000)} ${d}/${f}\n`)).join(""))],
  ['cd "$1" || exit 2; shift; for f do', ([dir, ...files]) => (isDir(dir) ? said(files.filter((f) => existsSync(join(dir, f))).map((f) => `${f}\n`).join("")) : said("", 2))],
  ['printf "%s\\n" "$1" >> "$2"', ([line, file]) => attempt(() => appendFileSync(file, `${line}\n`))],
  ['for d in "$1"/*/; do [ -f "${d}group.json"', ([dir]) => said(holding(dir, "group.json").map((d) => `\n@@GROUP\n${readFileSync(join(dir, d, "group.json"), "utf8")}`).join(""))],
  ['cd "$1/memory"', ([dir]) => said(names(join(dir, "memory")).sort().filter((f) => f.endsWith(".md") && f !== "archive.md").map((f) => `\n@@TOPIC ${f}\n${readFileSync(join(dir, "memory", f), "utf8")}`).join(""))],
];

let execPath = null; // the same for every home: asked for once

/** For `fake.tools`: by program name, whatever path it is run by. `fake`: whose home it is. */
export function inProcess(fake) {
  const each = (args, fn) => args.filter((a) => !a.startsWith("-")).map((a) => attempt(() => fn(a))).find((r) => r.code) ?? said();
  return {
    git: ([flag]) => (flag === "--exec-path" ? said((execPath ??= execFileSync("git", ["--exec-path"], { encoding: "utf8" }))) : PASS),
    sh: ([flag, script, , ...args]) => {
      if (flag === "--version") return said("sh\n");
      const body = flag === "-c" ? String(script).replace(/^PATH="[^"]*"; /, "") : "";
      return SCRIPTS.find(([opening]) => body.startsWith(opening))?.[1](args, fake.home) ?? PASS;
    },
    sleep: () => said(),
    mkdir: (args) => each(args, (a) => mkdirSync(a, { recursive: args.includes("-p") })),
    rmdir: (args) => each(args, (a) => rmdirSync(a)),
    rm: (args) => each(args, (a) => rmSync(a, { force: args.includes("-f") })),
    test: ([flag, path]) => said("", (flag === "-d" ? isDir(path) : flag === "-e" ? existsSync(path) : null) === null ? 2 : (flag === "-d" ? isDir(path) : existsSync(path)) ? 0 : 1),
  };
}
