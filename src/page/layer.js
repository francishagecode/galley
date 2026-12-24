// Where the text of a page is: every letter's place on the page and in the
// source, as the engine laid it out. With it, putting the cursor somewhere,
// selecting and moving up and down need nothing from the engine.
//
// Places on the page are in points from its top left, and places in the source
// are UTF-16 offsets into the text that was compiled.

/** Not from this file. */
export const NOWHERE = 0xffffffff;
/** All of the source it's from is this: no place inside it is known. */
const WHOLE = 1;
const GHOST = 2;
const TURNED = 4;

/** Makes a layer of what the engine sent about a page. */
export function readLayer({ at, runs, clusters, boxes, fonts, colors }, bytes) {
  const view = (offset, count, Kind) =>
    new Kind(bytes.buffer, bytes.byteOffset + at + offset * 4, count);
  const R = 8;
  const C = 5;
  const B = 6;
  const runF = view(0, runs * R, Float32Array);
  const runN = view(0, runs * R, Uint32Array);
  const clusterF = view(runs * R, clusters * C, Float32Array);
  const clusterN = view(runs * R, clusters * C, Uint32Array);
  const boxF = view(runs * R + clusters * C, boxes * B, Float32Array);
  const boxN = view(runs * R + clusters * C, boxes * B, Uint32Array);
  const spans = [];
  for (let r = 0; r < runs; r++) {
    const [baseline, size, ascent, descent] = runF.subarray(r * R, r * R + 4);
    const [first, count, font, color] = runN.subarray(r * R + 4, r * R + 8);
    const run = { baseline, size, ascent, descent, font: fonts[font], color: colors[color] };
    for (let c = first; c < first + count; c++) {
      const flags = clusterN[c * C + 4];
      spans.push({
        run,
        x: clusterF[c * C],
        w: clusterF[c * C + 1],
        f: clusterN[c * C + 2],
        t: clusterN[c * C + 3],
        whole: Boolean(flags & WHOLE),
        ghost: Boolean(flags & GHOST),
        turned: Boolean(flags & TURNED),
      });
    }
  }
  const areas = [];
  for (let b = 0; b < boxes; b++) {
    const [x0, y0, x1, y1] = boxF.subarray(b * B, b * B + 4);
    areas.push({ x0, y0, x1, y1, f: boxN[b * B + 4], t: boxN[b * B + 5] });
  }
  return new Layer(withoutMade(spans), areas);
}

const known = (c) => c.f !== NOWHERE;

/**
 * Text that Typst adds to something, like a heading's number, says it's from all
 * of that. There's no place for a cursor in it, unlike in the heading's own words.
 */
function withoutMade(clusters) {
  const wide = clusters.filter((c) => known(c) && c.whole && c.t - c.f > 1);
  if (!wide.length) return clusters;
  const starts = clusters.filter((c) => known(c) && !c.ghost).sort((a, b) => a.f - b.f);
  const made = new Map();
  for (const { f, t } of wide) {
    const key = `${f},${t}`;
    if (made.has(key)) continue;
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid].f < f) lo = mid + 1;
      else hi = mid;
    }
    let holds = false;
    for (let i = lo; i < starts.length && starts[i].f < t && !holds; i++) {
      const c = starts[i];
      holds = c.t <= t && !(c.f === f && c.t === t);
    }
    made.set(key, holds);
  }
  for (const c of wide) if (made.get(`${c.f},${c.t}`)) c.f = c.t = NOWHERE;
  return clusters;
}

export class Layer {
  /** `clusters` are `{ run, x, w, f, t, whole, ghost, turned }`, in reading order. */
  constructor(clusters, areas = []) {
    this.clusters = clusters;
    this.areas = areas;
    this.lines = linesOf(clusters);
    // In the order of the source, to find a place in it.
    this.order = clusters.filter(known).sort((a, b) => a.f - b.f || a.t - b.t);
    this.lines.forEach((line) => line.clusters.forEach((c) => (c.line = line)));
  }

  /** The first place in `order` that starts at or after `pos`. */
  after(pos) {
    const { order } = this;
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[mid].f < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Where a cursor at `pos` in the source is: `{ x, line, run, gap }`, with
   * `gap` how far in the source it is from the letter it's beside. The same
   * text can be in several places (a heading and the table of contents), and
   * all of them come back. `side` is which of two lines it's on when it's
   * between them: -1 for the end of the first.
   */
  carets(pos, side = 1) {
    const { order } = this;
    const found = new Map(); // by line and side
    let gapBefore = Infinity;
    let gapAfter = Infinity;
    const at = this.after(pos);
    const add = (c, right, gap) => {
      const key = `${this.lines.indexOf(c.line)}${right}`;
      const x = right ? c.x + c.w : c.x;
      if (!found.has(key)) found.set(key, { x, line: c.line, run: c.run, gap, right, cluster: c });
    };
    for (let i = at; i < order.length; i++) {
      const c = order[i];
      if (c.f - pos > gapAfter) break;
      gapAfter = c.f - pos;
      add(c, false, gapAfter);
    }
    // One that ends at or before it, or that it's in the middle of.
    for (let i = at - 1; i >= 0; i--) {
      const c = order[i];
      if (c.t > pos) {
        const part = c.whole ? 0.5 : (pos - c.f) / (c.t - c.f);
        const key = `${this.lines.indexOf(c.line)}in`;
        const x = c.x + c.w * (c.whole ? Math.round(part) : part);
        if (!found.has(key)) {
          found.set(key, {
            x,
            line: c.line,
            run: c.run,
            gap: 0,
            right: true,
            cluster: c,
            in: true,
          });
        }
        gapBefore = 0;
        continue;
      }
      if (pos - c.t > gapBefore || pos - c.f > 4000) break;
      gapBefore = pos - c.t;
      add(c, true, gapBefore);
    }
    const gap = Math.min(gapBefore, gapAfter);
    const all = [...found.values()].filter((c) => c.gap === gap);
    // Between two letters of a line, it goes with the one before it. Between two
    // lines, `side` says.
    return all.filter((c) => {
      const twins = all.filter((o) => o !== c && o.right !== c.right);
      if (!twins.length) return true;
      if (twins.some((o) => o.line === c.line)) return c.right;
      if (twins.length !== 1 || all.length !== 2) return true;
      return side < 0 ? c.right : !c.right;
    });
  }

  /** The letters from `f` to `t`, as bars on each line: `{ x0, x1, line }`. */
  /** The same for many ranges at once, in order, for what a search finds. */
  barsOf(ranges) {
    const bars = [];
    for (const line of this.lines) {
      let bar = null;
      let own = -1;
      for (const c of line.clusters) {
        if (!known(c)) continue;
        // The last that starts before the letter's end.
        let lo = 0;
        let hi = ranges.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (ranges[mid].from < c.t) lo = mid + 1;
          else hi = mid;
        }
        const at = lo - 1;
        if (at < 0 || ranges[at].to <= c.f || c.ghost) bar = null;
        else if (bar && own === at) bar.x1 = Math.max(bar.x1, c.x + c.w);
        else {
          own = at;
          bars.push((bar = { x0: c.x, x1: c.x + c.w, line }));
        }
      }
    }
    return bars;
  }

  bars(f, t) {
    const bars = [];
    if (f >= t) return bars;
    for (const line of this.lines) {
      let bar = null;
      for (const c of line.clusters) {
        const inside = known(c) && c.f < t && c.t > f && !c.ghost;
        if (!inside) {
          // A space between words of the selection that isn't from the source.
          if (known(c)) bar = null;
          continue;
        }
        const part = (pos) => (c.whole ? (pos <= c.f ? 0 : 1) : (pos - c.f) / (c.t - c.f));
        const x0 = c.x + c.w * Math.max(0, part(Math.max(f, c.f)));
        const x1 = c.x + c.w * Math.min(1, part(Math.min(t, c.t)));
        if (bar && x0 - bar.x1 < line.size * 2) {
          bar.x1 = Math.max(bar.x1, x1);
          bar.x0 = Math.min(bar.x0, x0);
        } else {
          bar = { x0, x1, line };
          bars.push(bar);
        }
      }
    }
    return bars;
  }

  /** Everything that's from `f` to `t`, as one rectangle, or null. */
  bounds(f, t) {
    let r = null;
    const add = (x0, y0, x1, y1) => {
      r = r
        ? {
            x0: Math.min(r.x0, x0),
            y0: Math.min(r.y0, y0),
            x1: Math.max(r.x1, x1),
            y1: Math.max(r.y1, y1),
          }
        : { x0, y0, x1, y1 };
    };
    for (const c of this.order) {
      if (c.f >= t) break;
      if (c.t <= f || c.f < f) continue;
      add(c.x, c.run.baseline - c.run.ascent, c.x + c.w, c.run.baseline + c.run.descent);
    }
    for (const a of this.areas) if (a.f >= f && a.t <= t) add(a.x0, a.y0, a.x1, a.y1);
    return r;
  }

  /**
   * The place in the source nearest a point: `{ pos, side, cluster, line,
   * inside }`, `inside` when the point is on the letter. Null on a page with
   * nothing from the source.
   */
  hit(x, y) {
    let best = null;
    let least = Infinity;
    for (const line of this.lines) {
      if (!line.clusters.some(known)) continue;
      const dy = Math.max(line.top - y, y - line.bottom, 0);
      const dx = Math.max(line.x0 - x, x - line.x1, 0);
      // Lines beside each other are columns: nearer sideways wins then.
      const away = dy * 4 + dx;
      if (away < least) {
        least = away;
        best = line;
      }
    }
    return best && this.hitLine(best, x, y);
  }

  hitLine(line, x, y = null) {
    let near = null;
    let least = Infinity;
    for (const c of line.clusters) {
      // The space that a line was broken at is still there, with no width.
      if (!known(c) || (c.w < 0.01 && near)) continue;
      const away = Math.max(c.x - x, x - c.x - c.w, 0);
      if (away < least) {
        least = away;
        near = c;
      }
    }
    if (!near) return null;
    const right = x > near.x + near.w / 2;
    // Of a ligature, which of its letters.
    const letters = near.whole ? 1 : near.t - near.f;
    const part = Math.min(Math.max((x - near.x) / (near.w || 1), 0), 1);
    const pos = letters > 1 ? near.f + Math.round(part * letters) : right ? near.t : near.f;
    const isLast = right && near === line.clusters.findLast((c) => known(c) && c.w >= 0.01);
    const inside = least === 0 && (y === null || (y >= line.top && y <= line.bottom));
    return { pos, side: isLast ? -1 : 1, cluster: near, line, inside };
  }

  /** The line above or below one, in its column where there are several. */
  beside(line, x, down) {
    let best = null;
    let least = Infinity;
    for (const other of this.lines) {
      if (other === line || !other.clusters.some((c) => known(c) && !c.turned)) continue;
      const dy = down ? other.baseline - line.baseline : line.baseline - other.baseline;
      if (dy <= line.size * 0.4) continue;
      const dx = Math.max(other.x0 - x, x - other.x1, 0);
      const apart = Math.min(other.x1, line.x1) < Math.max(other.x0, line.x0) ? 1 : 0;
      const away = dy + dx * 0.25 + apart * 40;
      if (away < least) {
        least = away;
        best = other;
      }
    }
    return best;
  }

  /** The first or last line with text from the source, at `x`. */
  edge(x, last) {
    let best = null;
    for (const line of this.lines) {
      if (!line.clusters.some((c) => known(c) && !c.turned)) continue;
      const nearer =
        !best || (last ? line.baseline > best.baseline : line.baseline < best.baseline);
      if (nearer && (!best || line.x1 >= x || best.x1 < x)) best = line;
    }
    return best;
  }
}

/**
 * Whether two letters on the same height aren't on the same line: they're in
 * different columns or cells of a table, or something is between them.
 */
function isApart(a, b, size) {
  const gap = b.x - a.x - a.w;
  if (gap > size * 2.5) return true;
  const between = known(a) && known(b) ? b.f - a.t : 0;
  return gap > size * 0.3 && (between > 2 || between < 0);
}

/**
 * Puts clusters that are beside each other on a line together:
 * `{ clusters, baseline, top, bottom, x0, x1, size }`.
 */
function linesOf(clusters) {
  const lines = [];
  let line = null;
  for (const c of clusters) {
    const { run } = c;
    const end = line?.clusters.at(-1);
    const goesOn =
      line &&
      Math.abs(run.baseline - line.baseline) < Math.max(run.size, line.size) * 0.6 &&
      c.x >= end.x - 0.5 &&
      !isApart(end, c, Math.max(run.size, line.size));
    if (!goesOn) {
      line = { clusters: [], baseline: run.baseline, size: 0, x0: Infinity, x1: -Infinity };
      line.top = Infinity;
      line.bottom = -Infinity;
      lines.push(line);
    }
    line.clusters.push(c);
    if (run.size > line.size) {
      line.size = run.size;
      line.baseline = run.baseline;
    }
    line.x0 = Math.min(line.x0, c.x);
    line.x1 = Math.max(line.x1, c.x + c.w);
    line.top = Math.min(line.top, run.baseline - run.ascent);
    line.bottom = Math.max(line.bottom, run.baseline + run.descent);
  }
  return lines;
}
