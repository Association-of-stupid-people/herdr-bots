// Color arithmetic for the kit. A theme's colors may be see-through (#rrggbbaa), and some of them are
// too weak to read text in. No gpui here.

const parts = (c) => { const h = String(c).slice(1), n = (i) => parseInt(h.slice(i, i + 2), 16); return [n(0), n(2), n(4), h.length > 6 ? n(6) / 255 : 1]; };
const hex = (values) => `#${values.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** `top` as it shows over an opaque `base`. */
export const over = (top, base) => { const [r, g, b, a] = parts(top), under = parts(base); return hex([r, g, b].map((v, i) => v * a + under[i] * (1 - a))); };
/** `a` moved `k` (0 to 1) of the way to `b`. */
export const mix = (a, b, k) => { const x = parts(a), y = parts(b); return hex([0, 1, 2].map((i) => x[i] * (1 - k) + y[i] * k)); };

const luminance = (c) => {
  const [r, g, b] = parts(c).slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast of two opaque colors, 1 to 21. */
export const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

/** `color`, moved toward `ink` only as far as it takes to stand `min`:1 off every one of `grounds`. */
export function readable(color, grounds, min, ink) {
  for (let k = 0; k <= 20; k++) { const c = mix(color, ink, k / 20); if (grounds.every((g) => contrast(c, g) >= min)) return c; }
  return ink;
}

/** A wash made `k` times as strong. An opaque one moves toward `ink` instead. */
export const deeper = (c, k, ink) => { const [r, g, b, a] = parts(c); return a < 1 ? hex([r, g, b, Math.min(1, a * k) * 255]) : mix(c, ink, (k - 1) * 0.15); };
