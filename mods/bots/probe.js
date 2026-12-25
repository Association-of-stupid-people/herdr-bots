// Runs a program for a look around (detection, model lists): it has a time limit, and when it ends,
// in time or not, everything it started ends with it. The host's own timeout ends only the program
// itself; `opencode models` starts a service that would stay behind.

import { home, readTextFile, writeTextFile } from "herdr";
import { exec, argvOf, IS_WINDOWS } from "./win.js";

// Windows: a job that kills its members when its last handle closes. A script joins it first, so
// all it starts is in it, detached or not, and all of that dies as the script exits or is killed.
const JOB = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class HerdrProbeJob {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr a, IntPtr n);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr j, int cls, ref LIMITS info, int len);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a, b; public uint Flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct LIMITS { public BASIC Basic; public IO Io; public UIntPtr m1, m2, m3, m4; }
  public static bool Hold() {
    var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero); var l = new LIMITS(); l.Basic.Flags = 0x2000; // kill on job close
    return SetInformationJobObject(job, 9, ref l, Marshal.SizeOf(l)) && AssignProcessToJobObject(job, GetCurrentProcess());
  }
}
'@
if (-not [HerdrProbeJob]::Hold()) { [Console]::Error.Write('could not hold what this would start'); exit 126 }
function Get-Quoted($s) { if ($s -ne '' -and $s -notmatch '[\\s"]') { $s } else { '"' + ($s -replace '(\\\\*)"', '$1$1\\"' -replace '(\\\\+)$', '$1$1') + '"' } }
`;

// Runs a program to its end or its limit, and gives back what it wrote.
const PS = `${JOB}
$limit, $program, $rest = $args
$line = (@($rest) | Where-Object { $_ -ne $null } | ForEach-Object { Get-Quoted $_ }) -join ' '
$psi = New-Object Diagnostics.ProcessStartInfo
if ($program -match '\\.(cmd|bat)$') { $psi.FileName = $env:ComSpec; $psi.Arguments = "/d /s /c \`"\`"$program\`" $line\`"" }
else { $psi.FileName = $program; $psi.Arguments = $line }
$psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
try { $p = [Diagnostics.Process]::Start($psi) } catch { [Console]::Error.Write($_.Exception.Message); exit 127 }
$p.StandardInput.Close()
$out = New-Object IO.MemoryStream; $err = New-Object IO.MemoryStream
$copy = [Threading.Tasks.Task[]]@($p.StandardOutput.BaseStream.CopyToAsync($out), $p.StandardError.BaseStream.CopyToAsync($err))
$done = $p.WaitForExit([int]$limit)
# What it wrote is here; a child it left may hold the pipes open, so this wait is bounded.
if ($done) { [void][Threading.Tasks.Task]::WaitAll($copy, 500) }
[Console]::Out.Write([Text.Encoding]::UTF8.GetString($out.ToArray()))
[Console]::Error.Write([Text.Encoding]::UTF8.GetString($err.ToArray()))
if (-not $done) { exit 124 }
exit $p.ExitCode
`;

// Runs a program that stays (a bridge), in this console, for as long as it runs.
const HOLD_PS = `${JOB}
$program, $rest = $args
$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName = $program; $psi.UseShellExecute = $false
$psi.Arguments = (@($rest) | Where-Object { $_ -ne $null } | ForEach-Object { Get-Quoted $_ }) -join ' '
try { $p = [Diagnostics.Process]::Start($psi) } catch { [Console]::Error.Write($_.Exception.Message); exit 127 }
$p.WaitForExit()
exit $p.ExitCode
`;

// Elsewhere: what it starts carries a mark in its environment, and every process with the mark is
// ended afterwards (a detached one leaves the process group, but keeps its environment).
export const SH = `# herdr-probe
secs=$1; shift
mark="$$.$secs.$(date +%s)"
HERDR_PROBE="$mark" "$@" </dev/null &
p=$!
( trap 'kill $s 2>/dev/null; exit' TERM; sleep "$secs" & s=$!; wait $s; kill -KILL $p ) >/dev/null 2>&1 </dev/null &
w=$!
wait $p 2>/dev/null; rc=$?
if kill -0 $w 2>/dev/null; then kill $w 2>/dev/null; else [ $rc -eq 137 ] && rc=124; fi
if [ -r /proc/self/environ ]; then
  for f in $(grep -lzxF "HERDR_PROBE=$mark" /proc/[0-9]*/environ 2>/dev/null); do q=\${f#/proc/}; kill -KILL "\${q%/environ}" 2>/dev/null; done
else
  ps -Eww -A -o pid=,command= 2>/dev/null | awk -v k="HERDR_PROBE=" -v m="$mark" 'index($0, k m) { print $1 }' | while read -r q; do kill -KILL "$q" 2>/dev/null; done
fi
exit $rc
`;

// The same for one that stays: the mark is ended when the program ends and when the terminal does.
export const HOLD_SH = `# herdr-hold
mark="$$.$(date +%s)"
sweep() {
  if [ -r /proc/self/environ ]; then
    for f in $(grep -lzxF "HERDR_HOLD=$mark" /proc/[0-9]*/environ 2>/dev/null); do q=\${f#/proc/}; kill -KILL "\${q%/environ}" 2>/dev/null; done
  else
    ps -Eww -A -o pid=,command= 2>/dev/null | awk -v k="HERDR_HOLD=" -v m="$mark" 'index($0, k m) { print $1 }' | while read -r q; do kill -KILL "$q" 2>/dev/null; done
  fi
}
trap sweep EXIT
trap 'exit 129' HUP INT TERM
HERDR_HOLD="$mark" "$@" </dev/null &
wait $!
`;

// Each script is written once, however many ask for it at the same time.
const writing = new Map();
function script(name, code) {
  let wait = writing.get(name);
  if (!wait) {
    wait = (async () => {
      const dir = `${home()}/.herdr/bots-state`, path = `${dir}/${name}.ps1`;
      await exec("mkdir", ["-p", dir]);
      const had = await readTextFile(path);
      if (had !== code) await writeTextFile(path, code, had);
      return path;
    })().finally(() => writing.delete(name));
    writing.set(name, wait);
  }
  return wait;
}
const powershell = (file, args) => ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args];

/** What to start for `argv` so that everything it starts ends with it, however it ends. */
export async function held(argv) {
  return IS_WINDOWS ? powershell(await script("ps-hold", HOLD_PS), argv) : ["sh", "-c", HOLD_SH, "sh", ...argv];
}

/** { code, stdout, stderr } of `path args`; code 124 when it did not end within `limit` ms. */
export async function probe(path, args = [], limit = 30000) {
  const argv = [...argvOf(path), ...args];
  // The host's own limit is only behind this one.
  const options = { timeout: limit + 20000 };
  if (!IS_WINDOWS) return exec("sh", ["-c", SH, "sh", String(Math.ceil(limit / 1000)), ...argv], options);
  const [program, ...rest] = powershell(await script("ps-probe", PS), [String(limit), ...argv]);
  return exec(program, rest, options);
}
