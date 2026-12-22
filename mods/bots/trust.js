// Claude Code's "Trust this folder?", which would leave a bot waiting with nobody looking. The mod
// answers it for the folders it made itself, and only those: trusting a folder lets its hooks and
// settings run code. The permission level of the bot is not changed, and the other first-run
// warning (Bypass Permissions mode) is the owner's to accept.

import { samePath, stateDir, trustAt } from "./store.js";
import { workerMade } from "./work.js";

/**
 * May the question in terminal `t` of bot `b` be answered without the owner? A chat or a run: in the
 * bot's own home (or its state folder). A worker: where the mod started it, the project itself or a
 * worktree the mod made of it, when that project is open as a space now. `projects()`: [{ path }].
 */
export async function mayTrust(b, t, projects) {
  if (!t.cwd) return false;
  const n = t.labels?.worker;
  if (n == null) return [b.home, stateDir(b)].some((dir) => samePath(dir, t.cwd));
  const made = await workerMade(b, n);
  return Boolean(made?.own) && samePath(made.folder, t.cwd) && projects().some((p) => samePath(p.path, made.project));
}

/** Answers it when allowed. True: answered; false: tried, and it is still there; null: the owner's to answer (the card). */
export async function trustFor(b, t, projects) {
  // The screen must name the folder the terminal is in.
  return (await mayTrust(b, t, projects)) ? trustAt(t.address, t.cwd) : null;
}
