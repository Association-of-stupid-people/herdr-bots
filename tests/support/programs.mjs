// Programs a fake machine "has": found on PATH and by --version, and answered by fake.commands[name].
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake } from "./harness.mjs";

export const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
export const no = (stderr = "", code = 1) => ({ code, stdout: "", stderr });

export function programs(...names) {
  const exe = (n) => `C:/h/${n}.exe`;
  fake.commands["where.exe"] = (args) => (["hc", "claude", ...names].includes(args[0]) ? ok(`${exe(args[0])}\r\n`) : no());
  for (const n of ["hc", "claude", ...names]) {
    const answer = (args, options) => (n === "hc" && args[0] === "--version" ? ok("hc 1.0.0") : fake.commands[n]?.(args, options) ?? ok("1.0.0"));
    // Windows is told of an .exe; elsewhere the program found is the file written here.
    fake.commands[exe(n)] = answer;
    fake.commands[join(fake.bin, n)] = answer;
    writeFileSync(join(fake.bin, n), "#!/bin/sh\n"); chmodSync(join(fake.bin, n), 0o755);
  }
}
