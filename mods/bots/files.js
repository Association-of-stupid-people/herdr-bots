// The Soul, Memory and Settings tabs of a bot's right panel. Each is drawn in its own module (soul.js, memui.js,
// settings.js) from the state main.js keeps (`v`); this file only places them in the panel.

import { v_flex } from "gpui-base";
import { soulBody, soulLeaveModal } from "./soul.js";
import { memoryBody } from "./memui.js";
import { settingsTab } from "./settings.js";

export function soulTab(v, b, t) {
  const leave = soulLeaveModal(v, t);
  return v_flex().flex_1().min_h(0).relative().px(14).pb(14).pt(2).child(soulBody(v, b, t)).when(Boolean(leave), (el) => el.child(leave));
}

export function memoryTab(v, b, t) {
  return v_flex().flex_1().min_h(0).px(14).pb(14).pt(2).child(memoryBody(v, b, t));
}

export { settingsTab };
