// Shows what is typed before Typst has laid it out: the letters are put on the
// page where they will most likely be, and the rest of the line makes room. The
// next compile puts the real thing in its place, usually before anyone could
// tell. It's what keeps typing instant in a book, where a compile takes longer
// than a frame.

/**
 * What a line looks like with edits in it that haven't been laid out yet.
 *
 *   edits   [{ f, t, insert, gap }] in the layer's places: what replaces what,
 *           and the source between the letter before and `f`
 *   near    `{ y, x }`, which of several places with the same text it is
 *   advance `advance(font, char)`, how wide a letter is, in ems
 *
 * Returns `{ line, parts, letters, width, edits }`: the parts of the line that
 * stay (`{ x0, x1, by }`), the letters to add (`{ char, x, run }`), how much wider
 * it gets, and for each edit where it is (`spot`) and the x of a cursor after each
 * of its letters (`at`). Null when it can't be told.
 */
export function draft(layer, edits, near, advance) {
  if (!edits.length || edits.some((e) => e.insert.includes("\n"))) return null;
  const spots = [];
  let line = null;
  for (const edit of edits) {
    const spot = nearest(layer.carets(edit.f, -1), near);
    if (!spot || spot.gap > 200 || spot.cluster.turned || !spot.run.color) return null;
    if (line && spot.line !== line) return null;
    line = spot.line;
    const gone = [];
    for (let i = layer.after(edit.f); i < layer.order.length; i++) {
      const c = layer.order[i];
      if (c.f >= edit.t) break;
      if (c.t > edit.t) continue;
      // More than what's on this line, or this isn't its only place.
      if (c.line !== line) {
        if (gone.length) return null;
        continue;
      }
      gone.push(c);
    }
    spots.push({ edit, spot, gone });
  }
  spots.sort((a, b) => a.edit.f - b.edit.f);

  // From the first change on. What's before it stays as it is.
  const parts = [];
  const letters = [];
  const places = [];
  let by = 0;
  let from = null; // where what's left of the line goes on
  for (const { edit, spot, gone } of spots) {
    const { run } = spot;
    const x0 = gone.length ? Math.min(...gone.map((c) => c.x)) : spot.x;
    const after = gone.length ? Math.max(...gone.map((c) => c.x + c.w)) : spot.x;
    if (from !== null && x0 > from) parts.push({ x0: from, x1: x0, by });
    let x = x0 + by;
    // Spaces at the end of a line have no place on the page.
    if (!gone.length && spot.right && /\s/.test(edit.gap)) {
      x += (advance(run.font, " ") ?? 0.25) * run.size;
    }
    const at = [x];
    for (const char of edit.insert) {
      const wide = advance(run.font, char);
      if (char.trim() && wide !== undefined) letters.push({ char, x, run });
      x += (wide ?? (char.trim() ? 0.5 : 0.25)) * run.size;
      // Two of them for a character of two units.
      for (let i = 0; i < char.length; i++) at.push(x);
    }
    by = x - after;
    from = after;
    places.push({ edit, run, at, spot });
  }
  parts.push({ x0: from, x1: line.x1, by });
  return { line, parts, letters, width: by, edits: places };
}

/** Of several places, the one nearest `near`. */
export function nearest(carets, near) {
  let best = null;
  let least = Infinity;
  for (const caret of carets) {
    const away = near
      ? Math.abs(caret.line.baseline - near.y) + Math.abs(caret.x - near.x) * 0.2
      : 0;
    if (away < least) {
      least = away;
      best = caret;
    }
  }
  return best;
}

/**
 * The strip of the page that a line's letters are in, as `{ y0, y1 }`: not more
 * of it than what the lines above and below leave.
 */
export function strip(layer, line) {
  let y0 = line.top;
  let y1 = line.bottom;
  for (const other of layer.lines) {
    if (other === line || other.x1 < line.x0 || other.x0 > line.x1) continue;
    const up = line.baseline - other.baseline;
    if (up > line.size * 0.5) y0 = Math.max(y0, other.baseline + other.size * 0.26);
    else if (up < -line.size * 0.5) y1 = Math.min(y1, other.baseline - other.size * 0.76);
  }
  return {
    y0: Math.min(y0, line.baseline - line.size * 0.76),
    y1: Math.max(y1, line.baseline + line.size * 0.24),
  };
}

/** The one colour that's behind the letters of a strip of pixels, or null. */
export function paper({ data, width, height }, x0, y0, x1, y1) {
  const counts = new Map();
  let seen = 0;
  const step = Math.max(1, Math.floor((x1 - x0) / 24));
  for (const y of [y0, y1 - 1]) {
    if (y < 0 || y >= height) continue;
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x += step) {
      const at = (y * width + x) * 4;
      const color = `${data[at]},${data[at + 1]},${data[at + 2]},${data[at + 3] / 255}`;
      counts.set(color, (counts.get(color) ?? 0) + 1);
      seen++;
    }
  }
  const [color, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return count >= seen * 0.6 ? color : null;
}

/** The letters of the fonts on the page, fetched when they're first needed. */
export class Letters {
  /** `fetch(font, chars)` resolves to `{ char: [advance, path] }`. */
  constructor(fetch, arrived) {
    this.fetch = fetch;
    this.arrived = arrived;
    this.fonts = new Map();
  }

  font(id) {
    let font = this.fonts.get(id);
    if (!font) {
      font = { letters: new Map(), asked: new Set() };
      this.fonts.set(id, font);
      let common = "";
      for (let c = 32; c < 127; c++) common += String.fromCharCode(c);
      this.ask(id, font, `${common}äöüÄÖÜßéèêàâçñ–—“”‘’…`);
    }
    return font;
  }

  async ask(id, font, chars) {
    for (const c of chars) font.asked.add(c);
    const got = await this.fetch(id, chars).catch(() => null);
    for (const [char, [advance, path]] of Object.entries(got ?? {})) {
      font.letters.set(char, { advance, path: new Path2D(path) });
    }
    if (got) this.arrived();
  }

  get(id, char) {
    const font = this.font(id);
    if (!font.asked.has(char)) this.ask(id, font, char);
    return font.letters.get(char);
  }

  advance = (id, char) => this.get(id, char)?.advance;
}
