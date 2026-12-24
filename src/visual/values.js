// Reads the values Typst code gives colours and lengths, where they're simple.

const COLORS = {
  black: "#000000",
  gray: "#aaaaaa",
  silver: "#dddddd",
  white: "#ffffff",
  navy: "#001f3f",
  blue: "#0074d9",
  aqua: "#7fdbff",
  teal: "#39cccc",
  eastern: "#239dad",
  purple: "#b10dc9",
  fuchsia: "#f012be",
  maroon: "#85144b",
  red: "#ff4136",
  orange: "#ff851b",
  yellow: "#ffdc00",
  olive: "#3d9970",
  green: "#2ecc40",
  lime: "#01ff70",
};

/** Typst's named colours, for a palette. */
export const NAMED_COLORS = Object.entries(COLORS);

/** The CSS colour of an argument such as `red` or `rgb("#ff0000")`. */
export function colorOf(arg) {
  if (!arg) return null;
  if (arg.k === "call") {
    const args = arg.c?.a ?? [];
    if (arg.c?.s === "rgb") {
      if (args[0]?.k === "str") {
        const hex = args[0].s.replace(/^#/, "");
        return /^([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex) ? `#${hex}` : null;
      }
      const parts = args.map((a) => a.s ?? "");
      if (parts.length >= 3 && parts.every((p) => /^[\d.]+%?$/.test(p))) {
        return `rgb(${parts.slice(0, 3).join(" ")}${parts[3] ? ` / ${parts[3]}` : ""})`;
      }
    }
    if (arg.c?.s === "luma") {
      const v = args[0]?.s ?? "";
      if (/^[\d.]+%$/.test(v)) return `rgb(${v} ${v} ${v})`;
      if (/^\d+$/.test(v)) return `rgb(${v} ${v} ${v})`;
    }
    return null;
  }
  return Object.hasOwn(COLORS, arg.s ?? "") ? COLORS[arg.s] : null;
}

/** A length such as `1.2em` or `14pt` in ems of 11pt text, Typst's default. */
export function lengthOf(value) {
  const [, n, unit] = /^(-?[\d.]+)(pt|em|mm|cm|in)$/.exec(value.trim()) ?? [];
  if (!n) return null;
  const perEm = { em: 1, pt: 11, mm: 11 / 2.8346, cm: 11 / 28.346, in: 11 / 72 }[unit];
  return Math.round((+n / perEm) * 1000) / 1000;
}
