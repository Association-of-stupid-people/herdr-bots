// A chat whose reply is being written, for the view tests: its session file, the hook's batches and the
// view's timers.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fake, mod, texts } from "./support/harness.mjs";
import { view, bot, term, idle } from "./ui-helpers.mjs";

export const said = new Map(); // session -> its lines
export const line = (id, who, text) => JSON.stringify(who === "user"
  ? { type: "user", uuid: id, timestamp: "2026-01-01T10:00:00Z", message: { content: text } }
  : { type: "assistant", uuid: id, timestamp: "2026-01-01T10:00:00Z", message: { content: [{ type: "text", text }] } });

/** `sh` as the chat's reader uses it; everything else it is asked for finds nothing. */
export function sessions() {
  said.clear();
  const sh = async (args) => {
    const script = String(args[1]), last = String(args.at(-1));
    if (script.includes('ls "$HOME"/.claude')) return { code: 0, stdout: `/t/${last}.jsonl\n`, stderr: "" };
    if (!script.includes("api-request")) return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: (said.get(/([^/]+)\.jsonl$/.exec(last)[1]) ?? []).join("\n"), stderr: "" };
  };
  fake.commands = new Proxy(fake.commands, { get: (all, name) => (/(^|[\\/])sh(\.exe)?$/.test(String(name)) ? sh : all[name]) });
}

/** One batch, as the hook leaves it on disk (stream.js). */
export async function wrote(b, chat, n, delta, { message = "m1", prompt = "p1", final = false, index = n } = {}) {
  const { filesOf } = await mod("bots/stream.js"), { dir } = filesOf(b, chat);
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/${prompt}.${n}`, `${JSON.stringify({ transcript_path: "/t/s.jsonl", turn_id: "t", message_id: message, index, final, delta })}\n`);
  await writeFile(`${dir}/head`, `${prompt}\n`);
}

/** The bot view on one bot whose Home Chat has one message. */
export async function shown(slug, status = "working") {
  const m = await view("view");
  const { v, cx } = m;
  sessions();
  said.set(`s-${slug}`, [line(`${slug}-1`, "user", "the question")]);
  const b = bot(slug, { session: `s-${slug}` });
  v.bots = [b]; v.itemsBy[slug] = []; v.workersBy[slug] = []; v.purpose[slug] = ""; v.listed = true; v.size = 1400;
  fake.terminals = [term(slug, status, { chat: "home" })];
  v.pick(slug, cx);
  await idle();
  return { ...m, b };
}
export const tick = async (m) => { m.cx.tick(200); await idle(); return m.draw(); };
export const textOf = (el) => texts(el).join("\n");
export const times = (el, what) => textOf(el).split(what).length - 1;
/** The view's timers run as the app runs them, over `ms`; `each` sees every step. (A step costs a tenth of a
 *  second on Windows: a long wait is given longer ones.) */
export async function live(t, m, ms, each, step = 500) {
  for (let done = 0; done < ms; done += step) {
    t.mock.timers.tick(step);
    m.cx.tick(100);
    m.cx.tick(200);
    // (Not in a made-up room: the slow timer reads the group's file, which isn't there.)
    if (!m.madeUp && (m.ran = (m.ran ?? 0) + step) % 1500 < step) m.cx.tick(1500);
    await idle();
    each?.();
  }
}
// (The step cards are made from these reads: they have none of their own.)
export const sessionReads = () => fake.log.exec.filter((x) => String(x.args[1]).includes("api-request")).length;
