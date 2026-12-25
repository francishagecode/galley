// An accent color of the user's own, in place of the theme's.

const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** How bright a color looks, from 0 to 1 (WCAG's relative luminance). */
function luminance(hex) {
  const [r, g, b] = channels(hex).map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** How well two colors can be told apart, from 1 to 21: text wants at least 4.5. */
export function contrast(a, b) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

/** `amount` (0 to 1) of the way from color `a` to `b`. */
function mix(a, b, amount) {
  const [from, to] = [channels(a), channels(b)];
  const mixed = from.map((value, i) => Math.round(value + (to[i] - value) * amount));
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * What goes with the accent `color`: `text`, a shade of it that can be read on
 * `background`, and `on`, for text on the color itself.
 */
export function accentShades(color, background) {
  const on = ["#ffffff", "#16171a"].find((it) => contrast(it, color) >= 3);
  const far = luminance(background) < 0.2 ? "#ffffff" : "#000000";
  let text = color;
  for (let amount = 0.1; contrast(text, background) < 4.5 && amount <= 1; amount += 0.1) {
    text = mix(color, far, amount);
  }
  return { text, on };
}

/** Whether `value` is a color as a color input has it. */
export const isColor = (value) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);

/** Gives the window the accent `color`, or the theme's own for "". */
export function applyAccent(color, body = document.body) {
  const { style } = body;
  const set = (name, value) =>
    value ? style.setProperty(name, value) : style.removeProperty(name);
  const own = isColor(color);
  const background = own && getComputedStyle(body).getPropertyValue("--bg-elev").trim();
  const { text, on } = own ? accentShades(color, isColor(background) ? background : "#141518") : {};
  set("--accent", own && color);
  set("--accent-text", text);
  set("--accent-fg", on);
}
