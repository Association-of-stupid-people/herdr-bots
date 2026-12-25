// What `hc read` shows of Claude Code 2.1.358 while it asks, copied from a real terminal (made-up work).
const rule = "─".repeat(120), dashed = "╌".repeat(120);
const screen = (lines) => [rule, ...lines, "[hc] only its screen: it is blocked; history is not scrolled in this state", ""].join("\n");

export const permission = (command = "touch made-by-test.txt") => screen([
  " Bash command", " Create empty file made-by-test.txt", "", dashed, ` ${command}`, dashed, "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and always allow access to D:\\work\\spike from this project",
  "   3. Yes, and switch to auto mode · auto mode handles these prompts for you",
  "   4. No",
  "",
  " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
]);

export const question = (current = "❯") => screen([
  "  Ask · Color", "", "  Which color?",
  `  ${current} 1. Red`, "       A warm, bold red.", "    2. Blue", "       A cool, calm blue.", "    3. Type something else",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
]);

export const size = () => screen([
  "  Ask  Size   Extras   Submit", "", "  Which size?",
  "  ❯ 1. Small", "       The small size.", "    2. Large", "       The large size.", "    3. Type something else", "",
  "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel",
]);

export const extras = (on = [], { submit = false, several = true } = {}) => screen([
  several ? "  Ask  Size ✔   Extras ✔   Submit" : "  Ask · Extras", "", "  Which extras?",
  ...["Salt", "Pepper", "Sugar"].flatMap((name, i) => [`  ${!submit && !i ? "❯" : " "} ${i + 1}. [${on.includes(i + 1) ? "✔" : " "}] ${name}`, `           Add ${name.toLowerCase()}.`]),
  "    4. [ ] Type something else", `  ${submit ? "❯" : " "}    ${several ? "Next" : "Submit"}`, "",
  `  ↑/↓ to navigate · ${several ? "←/→ to switch · " : ""}${submit ? "enter to confirm" : "space to toggle"} · esc to cancel`,
]);

export const submit = () => screen([
  "  Ask  Size ✔   Extras ✔   Submit", "", "  Size:    Large", "  Extras:  Salt, Sugar", "",
  "  ❯ 1. Submit answers", "    2. Cancel", "",
  "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel",
]);

export const plan = () => [
  "  ⎿  /plan to preview", "▔".repeat(120), "   Ready to code?", "   Here is Claude's plan:", `  ${"╌".repeat(116)}`,
  "   Context", "   Add a file.", `  ${"╌".repeat(116)}`, `  ${"─".repeat(116)}`,
  "   Would you like to proceed?", "",
  "   ❯ 1. Yes, and use auto mode", "     2. Yes, manually approve edits", "     3. Tell Claude what to change", "        shift+tab to approve with this feedback",
  "",
  "   ctrl+g to edit in Notepad · C:\\Users\\a\\.claude\\plans\\plan.md · esc to cancel",
  "[hc] only its screen: it is blocked; history is not scrolled in this state",
].join("\n");

export const idle = () => [`● Done.`, "", rule, '❯ Try "create a util"', rule, "  ⏸ manual mode on · ? for shortcuts", "[hc] incomplete: older output may be missing"].join("\n");
