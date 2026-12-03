// Windows support: the rest of the mod calls Unix tools (sh, mkdir, cp, stat, tail, ...)
// and a few macOS ones (open, pbcopy, osascript, sips). On Windows this `exec` runs the
// Unix tools from Git for Windows (Git Bash's usr/bin), maps `open` and `pbcopy` to their
// Windows counterparts (explorer; PowerShell's Set-Clipboard), and turns the Git Bash paths a shell prints (/c/Users/...) into
// paths Windows reads (C:/Users/...). Elsewhere it is Herdr's own `exec`, unchanged.
// macOS-only tools (osascript, sips, caffeinate) fail on Windows like a missing program,
// so the features that need them (picking or pasting a picture) stay unavailable there.

import { exec as herdrExec, home } from "herdr";

export const IS_WINDOWS = /^[A-Za-z]:[\\/]/.test(home() ?? "");

const UNIX = new Set(["sh", "mkdir", "cp", "mv", "rm", "rmdir", "test", "sleep", "unzip", "stat", "tail", "cat", "ls", "find"]);
// What `| pbcopy` becomes: stdin as UTF-8 text on the clipboard (clip.exe garbles non-ASCII).
const COPY = 'powershell.exe -NoProfile -NonInteractive -Command "[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())"';
const MAC_ONLY = new Set(["osascript", "sips", "pbcopy", "caffeinate"]);

let gitBin = null;
async function unixBin() {
  if (gitBin) return gitBin;
  let root = "C:/Program Files/Git";
  try {
    // e.g. C:/Program Files/Git/mingw64/libexec/git-core
    const r = await herdrExec("git", ["--exec-path"]);
    const p = r.stdout.trim().replace(/\\/g, "/");
    const m = /^(.*?)\/(mingw64|mingw32|clangarm64)\/libexec\/git-core$/i.exec(p);
    if (r.code === 0 && m) root = m[1];
  } catch {}
  gitBin = `${root}/usr/bin`;
  return gitBin;
}

// /c/Users/x -> C:/Users/x, at the start of each line
const winPaths = (s) => String(s ?? "").replace(/^\/([a-zA-Z])\//gm, (_, d) => `${d.toUpperCase()}:/`);

// Shell text that prints a file's mtime (seconds) or size (bytes), for GNU stat (Git for Windows, Linux) and BSD stat (macOS).
// GNU's `-c` goes first: GNU's `stat -f` succeeds too, but prints the filesystem's status.
export const mtimeOf = (file) => `$(stat -c %Y ${file} 2>/dev/null || stat -f %m ${file} 2>/dev/null || echo 0)`;
export const sizeOf = (file) => `$(stat -c %s ${file} 2>/dev/null || stat -f %z ${file} 2>/dev/null || echo 0)`;

function failed(command) {
  return { code: 127, stdout: "", stderr: `${command}: not available on Windows` };
}

export async function exec(command, args = [], options) {
  // on another machine (options.on) the tools are that machine's own
  if (!IS_WINDOWS || options?.on) return herdrExec(command, args, options);
  if (command === "open") {
    const target = String(args[0] ?? "");
    if (!target) return failed(command);
    const where = /^[a-z]+:\/\//i.test(target) ? target : target.replace(/\//g, "\\");
    // explorer exits 1 even when it opened the target
    const r = await herdrExec("explorer", [where], options);
    return { ...r, code: 0 };
  }
  if (MAC_ONLY.has(command)) return failed(command);
  if (UNIX.has(command)) {
    const bin = await unixBin();
    let a = args;
    if (command === "sh" && a[0] === "-c" && typeof a[1] === "string") {
      // the script's own tools (cat, tail, stat, ...) come from Git's usr/bin too;
      // `| pbcopy` becomes Set-Clipboard
      a = [a[0], `PATH="/usr/bin:$PATH"; ${a[1].replace(/\bpbcopy\b/g, () => COPY)}`, ...a.slice(2)];
    }
    const r = await herdrExec(`${bin}/${command}.exe`, a, options);
    return command === "sh" ? { ...r, stdout: winPaths(r.stdout) } : r;
  }
  return herdrExec(command, args, options);
}
