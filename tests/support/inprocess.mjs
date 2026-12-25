// The mod's small shell scripts and tools, answered in this process where a test is not about them. A
// real one costs 80-400 ms on Windows, and the suite started some ten thousand.
//
//   import { quick } from "./support/inprocess.mjs";
//   quick();                         // every reset() of this file from now on
//   quick({ real: ["lock"] });       // the same, but that script runs for real: the file is about it
//
// A script is known by its whole text (SCRIPTS, as the mod runs it): one the mod has changed runs for
// real again, never a stale answer. core-inprocess.test.mjs holds each answer against the real one.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, lstatSync, writeFileSync } from "node:fs";
import { answerHere, PASS } from "./herdr.mjs";

export const SCRIPTS = {
  bots: "if [ -e \"$1\" ]; then ls \"$1\" >/dev/null || exit 2; fi; for d in \"$1\"/*/; do [ -f \"${d}bot.json\" ] && basename \"$d\"; done; true",
  stamps: "n=$#; for d do [ -d \"$d\" ] && set -- \"$@\" \"$d\"; done; shift $n; [ $# = 0 ] || ls \"$@\" >/dev/null 2>&1 || for d do ls \"$d\" >/dev/null 2>&1 || echo \"!$d\"; done; n=$#; for d do for f in \"$d\"/*.json \"$d\"/.*.json; do [ -f \"$f\" ] && set -- \"$@\" \"$f\"; done; done; shift $n; [ $# = 0 ] || stat -c \"%Y %n\" \"$@\" 2>/dev/null || stat -f \"%m %N\" \"$@\" 2>/dev/null; true",
  groups: "for d in \"$1\"/*/; do [ -f \"${d}group.json\" ] && { printf \"\\n@@GROUP\\n\"; cat \"${d}group.json\"; }; done; true",
  above: "awk -v p=\"\\\"promptId\\\":\\\"$2\\\"\" 'index($0,p){f=1;exit} /\"type\":\"assistant\"/ && match($0,/\"uuid\":\"[^\"]*\"/){u=u substr($0,RSTART+8,RLENGTH-9) \"\\n\"} END{if(f)printf \"found\\n%s\",u}' \"${1% }\"",
  lsTrue: "ls \"$1\" 2>/dev/null; true",
  session: "ls \"$HOME\"/.claude/projects/*/\"$1\".jsonl 2>/dev/null | head -n 1",
  beat: "d=${1% }; mkdir -p \"$d\" && date +%s > \"$d/.alive.$$\" && mv -f \"$d/.alive.$$\" \"$d/.alive\"",
  mkdirChmod: "mkdir -p \"${1% }\" && chmod 700 \"${1% }\"",
  append: "cat \"$1\" >> \"$2\" && rm -f \"$1\"",
  memoryLines: "[ -e \"$1/memory\" ] && { ls \"$1/memory\" >/dev/null || exit 2; }; cd \"$1/memory\" 2>/dev/null || exit 0; for f in *.md; do [ -f \"$f\" ] && printf \"%s\\t%s\\n\" \"$f\" \"$(wc -l < \"$f\" | tr -d \" \")\"; done; true",
  topics: "cd \"$1/memory\" 2>/dev/null || exit 0; for f in *.md; do [ -f \"$f\" ] && [ \"$f\" != \"archive.md\" ] && { printf \"\\n@@TOPIC %s\\n\" \"$f\"; cat \"$f\"; }; done; true",
  mails: "cd \"$1\" 2>/dev/null || exit 0; for f in mail-*.md; do [ -f \"$f\" ] && printf \"%s\\n\" \"$f\"; done; true",
  moving: "for f in \"$1\"/.moving-*.json; do [ -f \"$f\" ] && [ -n \"$(find \"$f\" -mmin +10)\" ] && printf \"%s\\n\" \"${f##*/}\"; done; true",
  tail45: "[ -e \"$1\" ] || exit 0; tail -n 45 \"$1\"",
  tail400: "[ -e \"$1\" ] || exit 0; tail -n 400 \"$1\"",
  lock: "mkdir -p \"$1\"\n[ -d \"$2\" ] && {\n  m=3\n  for x in \"$2\".by-* \"$2\"/by-*; do [ -d \"$x\" ] || continue; who=${x##*by-}; [ -f \"$1/alive-${who%_*}\" ] && m=15; done\n  [ -n \"$(find \"$2\" -maxdepth 0 -mmin +$m 2>/dev/null)\" ] && { rmdir \"$2\".by-* \"$2\"/by-* 2>/dev/null; rmdir \"$2\" 2>/dev/null; }\n}\nmkdir \"$2\" && { for x in \"$2\".by-*; do [ -d \"$x\" ] && rmdir \"$x\"; done; mkdir \"$3\"; exit 0; }\nexit 1",
  holder: "[ -d \"$1\" ] || exit 1; for x in \"$1\".by-*; do [ -d \"$x\" ] && printf '%s\\n' \"${x##*.by-}\"; done; true",
  unlock: "rmdir \"$1\" 2>/dev/null && rmdir \"$2\"",
  size: "wc -c < \"$1\"",
  asks: "d=${1% }\ncase $d in */.herdr/bots-asks/?*) ;; *) exit 0 ;; esac\nfor x in \"$d\"/*/*; do\n  [ -f \"$x\" ] || continue\n  n=${x##*/}\n  case ${n%%.*} in ''|*[!0-9]*) continue ;; esac\n  case $n in *.took) continue ;; esac\n  kill -0 \"${n%%.*}\" 2>/dev/null || rm -f -- \"$x\"\ndone\nnow=$(date +%s)\nfor f in \"$d\"/*/*.req; do\n  [ -f \"$f\" ] || continue\n  s=${f%.req}\n  held=0\n  if [ -f \"$s.ans\" ]; then\n    held=1\n  elif [ -f \"$s.claim\" ]; then\n    t=\n    IFS= read -r t < \"$s.claim\"\n    # (One that says no time was left mid-way, or is being made just now: no buttons either way.)\n    case $t in ''|*[!0-9]*) held=1 ;; *) [ $((now - t)) -lt \"$3\" ] || held=1 ;; esac\n  fi\n  printf '\\001%s\\t%s\\t%s\\n' \"$(($(wc -c < \"$f\")))\" \"$held\" \"$f\"\n  head -c \"$2\" \"$f\"\n  printf '\\n'\ndone\ntrue",
  dropAsks: "d=${1% }; case $d in */.herdr/bots-asks/?*) rm -f -- \"$d\"/*.req \"$d\"/*.ans \"$d\"/*.claim \"$d\"/*.took \"$d\"/*.tmp \"$d\"/*/*.req \"$d\"/*/*.ans \"$d\"/*/*.claim \"$d\"/*/*.took \"$d\"/*/*.tmp ;; esac",
  clearChat: "d=${1% }\ncase $d in */.herdr/bots-stream/*/*/*) exit 0 ;; */.herdr/bots-stream/?*/?*) ;; *) exit 0 ;; esac\nbatch() {\n  f=${1##*/}\n  case $f in *.*) ;; *) return 1 ;; esac\n  case ${f%.*} in \"\"|*[!0-9A-Za-z-]*) return 1 ;; esac\n  case ${f##*.} in \"\"|*[!0-9]*) return 1 ;; esac\n  [ -f \"$1\" ] && [ ! -L \"$1\" ]\n}\nremove() {\n  d=$1\n  set --\n  for x in \"$d\"/*; do\n    case ${x##*/} in head|settings.json) [ -f \"$x\" ] && set -- \"$@\" \"$x\" ;; *) batch \"$x\" && set -- \"$@\" \"$x\" ;; esac\n  done\n  [ $# -eq 0 ] || rm -f -- \"$@\"\n  [ ! -d \"$d\" ] || rmdir \"$d\" 2>/dev/null\n}\nremove \"$d\"\nexit 0",
  emptyTurns: "d=${1% }\ncase $d in */.herdr/bots-stream/*/*/*) exit 0 ;; */.herdr/bots-stream/?*/?*) ;; *) exit 0 ;; esac\nbatch() {\n  f=${1##*/}\n  case $f in *.*) ;; *) return 1 ;; esac\n  case ${f%.*} in \"\"|*[!0-9A-Za-z-]*) return 1 ;; esac\n  case ${f##*.} in \"\"|*[!0-9]*) return 1 ;; esac\n  [ -f \"$1\" ] && [ ! -L \"$1\" ]\n}\nshift\nfor p in \"$@\"; do\n  for x in \"$d/$p\".*; do\n    batch \"$x\" || continue\n    c=\n    IFS= read -r c < \"$x\"\n    case $c in '{'*) echo x > \"$x\" ;; esac\n  done\ndone",
  wrapper: "_n=$#; while [ \"$_n\" -gt 0 ]; do _a=$1; shift; set -- \"$@\" \"${_a# }\"; _n=$((_n-1)); done; unset _n _a; PATH=\"/usr/bin:$PATH\"; exec \"$@\"",
};
const BY_TEXT = new Map(Object.entries(SCRIPTS).map(([name, text]) => [text, name]));

// The programs go by the system's clock, whatever a test does to Date: taken before any can.
const wallClock = Date.now;
const said = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
const attempt = (fn) => { try { fn(); return said(); } catch { return said("", 1); } };
const stat = (path) => { try { return statSync(path); } catch { return null; } };
const isDir = (path) => stat(path)?.isDirectory() ?? false;
const isFile = (path) => stat(path)?.isFile() ?? false;
const names = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };
const seen = (dir) => names(dir).filter((n) => !n.startsWith(".")); // as a shell's * sees it
const text = (path) => readFileSync(path, "utf8");
const older = (path, minutes) => { const s = stat(path); return Boolean(s) && wallClock() - s.mtimeMs > minutes * 60000; };
const cut = (path) => String(path).replace(/ $/, ""); // ${1% }
const lines = (body) => { const all = body.split("\n"); if (all.at(-1) === "") all.pop(); return all; };
/** The folders in `dir` that hold the file `file`. */
const holding = (dir, file) => seen(dir).filter((d) => isDir(`${dir}/${d}`) && isFile(`${dir}/${d}/${file}`));
const tail = (most) => ([path]) => {
  if (!existsSync(path)) return said();
  const all = text(path).split(/(?<=\n)/);
  return said(all.slice(-most).join(""));
};
// The marks beside a lock that say who holds it: <lock>.by-<module>_<n>.
const beside = (lock) => {
  const at = lock.lastIndexOf("/"), dir = lock.slice(0, at), lead = `${lock.slice(at + 1)}.by-`;
  return seen(dir).filter((n) => n.startsWith(lead)).map((n) => `${dir}/${n}`).filter(isDir);
};
// stream.js's own files in a chat's folder.
const batch = (path) => {
  const m = /^(.*)\.([^.]*)$/.exec(path.slice(path.lastIndexOf("/") + 1));
  return Boolean(m) && /^[0-9A-Za-z-]+$/.test(m[1]) && /^[0-9]+$/.test(m[2]) && isFile(path) && !lstatSync(path).isSymbolicLink();
};
const chatDir = (d) => !/\/\.herdr\/bots-stream\/.*\/.*\/.*$/s.test(d) && /\/\.herdr\/bots-stream\/.+\/./s.test(d);

// Each takes the script's arguments ($1 and on) and the programs' HOME.
export const ANSWERS = {
  session: ([id], home) => {
    const root = `${home.replace(/\\/g, "/")}/.claude/projects`, dir = seen(root).find((d) => existsSync(`${root}/${d}/${id}.jsonl`));
    return said(dir ? `${root}/${dir}/${id}.jsonl\n` : "");
  },
  bots: ([dir]) => {
    if (existsSync(dir) && isDir(dir)) { try { readdirSync(dir); } catch { return said("", 2); } }
    return said(holding(dir, "bot.json").map((d) => `${d}\n`).join(""));
  },
  stamps: (dirs) => {
    const there = dirs.filter(isDir);
    const shut = there.filter((d) => { try { readdirSync(d); return false; } catch { return true; } });
    const files = there.flatMap((d) => [...seen(d), ...names(d).filter((n) => n.startsWith("."))].filter((n) => n.endsWith(".json")).map((n) => `${d}/${n}`)).filter(isFile);
    return said(shut.map((d) => `!${d}\n`).join("") + files.map((f) => `${Math.floor(statSync(f).mtimeMs / 1000)} ${f}\n`).join(""));
  },
  groups: ([dir]) => said(seen(dir).filter((d) => isFile(`${dir}/${d}/group.json`)).map((d) => `\n@@GROUP\n${text(`${dir}/${d}/group.json`)}`).join("")),
  above: ([path, prompt]) => {
    let all;
    try { all = lines(text(cut(path))); } catch { return said("", 2); }
    const mine = `"promptId":"${prompt}"`;
    let ids = "";
    for (const line of all) {
      if (line.includes(mine)) return said(`found\n${ids}`);
      const uuid = line.includes('"type":"assistant"') && /"uuid":"[^"]*"/.exec(line);
      if (uuid) ids += `${uuid[0].slice(8, -1)}\n`;
    }
    return said();
  },
  lsTrue: ([dir]) => said(isDir(dir) ? seen(dir).map((n) => `${n}\n`).join("") : existsSync(dir) ? `${dir}\n` : ""),
  beat: ([root]) => attempt(() => {
    mkdirSync(cut(root), { recursive: true });
    writeFileSync(`${cut(root)}/.alive`, `${Math.floor(wallClock() / 1000)}\n`);
  }),
  mkdirChmod: ([dir]) => attempt(() => mkdirSync(cut(dir), { recursive: true })),
  append: ([from, to]) => attempt(() => {
    appendFileSync(to, ""); // the shell opens it before cat fails
    appendFileSync(to, readFileSync(from));
    rmSync(from, { force: true });
  }),
  memoryLines: ([home]) => said(seen(`${home}/memory`).filter((f) => f.endsWith(".md") && isFile(`${home}/memory/${f}`)).map((f) => `${f}\t${text(`${home}/memory/${f}`).split("\n").length - 1}\n`).join("")),
  topics: ([home]) => said(seen(`${home}/memory`).filter((f) => f.endsWith(".md") && f !== "archive.md" && isFile(`${home}/memory/${f}`)).map((f) => `\n@@TOPIC ${f}\n${text(`${home}/memory/${f}`)}`).join("")),
  mails: ([dir]) => said(seen(dir).filter((f) => f.startsWith("mail-") && f.endsWith(".md") && isFile(`${dir}/${f}`)).map((f) => `${f}\n`).join("")),
  moving: ([dir]) => said(names(dir).filter((f) => f.startsWith(".moving-") && f.endsWith(".json") && isFile(`${dir}/${f}`) && older(`${dir}/${f}`, 10)).map((f) => `${f}\n`).join("")),
  tail45: tail(45),
  tail400: tail(400),
  lock: ([state, lock, mine]) => {
    mkdirSync(state, { recursive: true });
    if (isDir(lock)) {
      const marks = () => [...beside(lock), ...seen(lock).filter((n) => n.startsWith("by-")).map((n) => `${lock}/${n}`).filter(isDir)];
      const most = marks().some((m) => isFile(`${state}/alive-${m.slice(m.lastIndexOf("by-") + 3).replace(/_[^_]*$/, "")}`)) ? 15 : 3;
      if (older(lock, most)) { for (const m of marks()) attempt(() => rmdirSync(m)); attempt(() => rmdirSync(lock)); }
    }
    try { mkdirSync(lock); } catch { return said("", 1); }
    for (const m of beside(lock)) attempt(() => rmdirSync(m));
    attempt(() => mkdirSync(mine));
    return said();
  },
  holder: ([lock]) => (isDir(lock) ? said(beside(lock).map((m) => `${m.slice(m.lastIndexOf(".by-") + 4)}\n`).join("")) : said("", 1)),
  unlock: ([mine, lock]) => attempt(() => { rmdirSync(mine); rmdirSync(lock); }),
  // A file that isn't there is left to the real one: what it exits with differs between shells.
  size: ([path]) => (isFile(path) ? said(`${statSync(path).size}\n`) : PASS),
  // Only where there is nothing to list: what there is, the real one reads (it asks which hooks run).
  asks: ([dir]) => (seen(cut(dir)).some((chat) => seen(`${cut(dir)}/${chat}`).length) ? PASS : said()),
  dropAsks: ([dir]) => {
    const d = cut(dir);
    if (!/\/\.herdr\/bots-asks\/./.test(d)) return said();
    for (const folder of [d, ...seen(d).map((n) => `${d}/${n}`).filter(isDir)]) for (const n of seen(folder)) {
      if (/\.(req|ans|claim|took|tmp)$/.test(n)) attempt(() => rmSync(`${folder}/${n}`, { force: true }));
    }
    return said();
  },
  clearChat: ([dir]) => {
    const d = cut(dir);
    if (!chatDir(d)) return said();
    for (const n of seen(d)) if (n === "head" || n === "settings.json" ? isFile(`${d}/${n}`) : batch(`${d}/${n}`)) attempt(() => rmSync(`${d}/${n}`, { force: true }));
    if (isDir(d)) attempt(() => rmdirSync(d));
    return said();
  },
  emptyTurns: ([dir, ...prompts]) => {
    const d = cut(dir);
    if (!chatDir(d)) return said();
    for (const p of prompts) for (const n of seen(d).filter((f) => f.startsWith(`${p}.`))) {
      if (batch(`${d}/${n}`) && text(`${d}/${n}`).startsWith("{")) writeFileSync(`${d}/${n}`, "x\n");
    }
    return said();
  },
};

let execPath = null; // the same for every home: asked for once

/**
 * For `fake.tools`: by program name, whatever path it is run by. `nowait`: a `sleep` returns at once,
 * for a test that repeats a start many times over and waits for nothing that takes time.
 */
export function inProcess(fake, { real = [], nowait = false } = {}) {
  const each = (args, fn) => args.filter((a) => !a.startsWith("-")).map((a) => attempt(() => fn(a))).find((r) => r.code) ?? said();
  const tools = {
    git: ([flag]) => (flag === "--exec-path" ? said((execPath ??= execFileSync("git", ["--exec-path"], { encoding: "utf8" }))) : PASS),
    sh: (args, options, command) => {
      // (A path where no sh is must stay one: the mod looks for it in several places.)
      if (args[0] === "--version") return command === "sh" || existsSync(command) ? said("sh\n") : PASS;
      if (args[0] !== "-c") return PASS;
      const script = String(args[1]).replace(/^PATH="[^"]*"; /, ""), rest = args.slice(3);
      const name = BY_TEXT.get(script);
      // The mod's way past quoting: the program and its arguments, each with a space after it.
      if (name === "wrapper") {
        const [program, ...more] = rest.map((a) => String(a).replace(/^ /, ""));
        return tools[program?.split(/[\\/]/).at(-1).replace(/\.exe$/i, "")]?.(more, options, program) ?? PASS;
      }
      return name && !real.includes(name) ? ANSWERS[name](rest, fake.env.HOME ?? fake.home) : PASS;
    },
    mkdir: (args) => each(args, (a) => mkdirSync(a, { recursive: args.includes("-p") })),
    rmdir: (args) => each(args, (a) => rmdirSync(a)),
    // The machine's own gh would be found where installers put it, and asked with the person's login.
    gh: ([first]) => (first === "--version" ? said("gh version 0.0.0 (a test's)\n") : { code: 1, stdout: "", stderr: "gh: not signed in" }),
  };
  if (nowait) tools.sleep = () => said();
  return tools;
}

/** Has every reset() from here on answer these in this process. */
export const quick = (how) => answerHere((fake) => inProcess(fake, how));
