// A long test file runs as several processes side by side. <name>.test.mjs says into how many with
// split(n) or part(n) and is part 1; each <name>.partK.test.mjs sets globalThis.PART = K and imports
// it, with a home and a fake host of its own. core-parts.test.mjs checks that none is missing.
import real from "node:test";

/** Which part this process is of `of`: `mine` from 0. For the seeds or rounds of one long test. */
export const part = (of) => ({ mine: (globalThis.PART ?? 1) - 1, of });

/** In place of node:test's `test`: every `of`-th of them, in the order written, is this part's. */
export function split(of) {
  const { mine } = part(of);
  let at = 0;
  return (...given) => (at++ % of === mine ? real(...given) : undefined);
}
