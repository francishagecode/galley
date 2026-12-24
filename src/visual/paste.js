// Pasting: rich text from browsers and word processors as Typst markup, and
// what's copied or pasted here without leaving half a marker behind.
import { EditorView } from "@codemirror/view";
import { deleteSelected, plan } from "./edits.js";
import { escaped, textBlocks } from "./format.js";
import { indentOf, pairs } from "./guard.js";
import { visualField } from "./state.js";
import { ITEMS, markBody, markName, pathAt } from "./tree.js";

// ---------------------------------------------------------------------------
// Rich text, as the clipboard has it: HTML.

const HEADING = /^h([1-6])$/;
const SKIP = new Set(["style", "script", "meta", "link", "title", "head", "template", "noscript"]);
const BLOCKS = new Set(
  (
    "address article aside blockquote body center dd details div dl dt fieldset figcaption figure " +
    "footer form h1 h2 h3 h4 h5 h6 header hr html li main nav ol p pre section summary table ul"
  ).split(" "),
);
const MONO = /mono|courier|consolas|menlo|monaco/i;

const nameOf = (node) => (node.nodeType === 1 ? node.nodeName.toLowerCase() : "");
const css = (node, name) => {
  const style = node.getAttribute("style") ?? "";
  const found = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i").exec(style);
  return found?.[1].trim().toLowerCase() ?? null;
};

/** How the text in `node` is styled, from its tag and its own CSS. */
function styleOf(node, style) {
  const out = { ...style };
  const name = nameOf(node);
  if (name === "b" || name === "strong") out.strong = true;
  if (name === "i" || name === "em" || name === "cite") out.emph = true;
  if (name === "u" || name === "ins") out.underline = true;
  if (name === "s" || name === "del" || name === "strike") out.strike = true;
  if (name === "mark") out.highlight = true;
  if (name === "sub") out.sub = true;
  if (name === "sup") out.super = true;
  if (["code", "kbd", "samp", "tt", "pre"].includes(name)) out.raw = true;
  if (name === "a") {
    const href = node.getAttribute("href") ?? "";
    if (/^(https?|mailto|tel):/i.test(href)) out.link = href;
  }
  const weight = css(node, "font-weight");
  if (weight) out.strong = /^(bold|bolder|[6-9]00)$/.test(weight);
  const slant = css(node, "font-style");
  if (slant) out.emph = /italic|oblique/.test(slant);
  const line = css(node, "text-decoration") ?? css(node, "text-decoration-line");
  if (line && !out.link) {
    if (/underline/.test(line)) out.underline = true;
    if (/line-through/.test(line)) out.strike = true;
  }
  const raised = css(node, "vertical-align");
  if (raised === "super") out.super = true;
  if (raised === "sub") out.sub = true;
  if (MONO.test(css(node, "font-family") ?? "")) out.raw = true;
  return out;
}

/** The text in `node` as runs of one style each: { text, style } or a break. */
function runsIn(node, style, out) {
  if (node.nodeType === 3) {
    const text = node.nodeValue.replace(/[\s\u00a0]+/g, " ");
    if (text) out.push({ text, style });
    return;
  }
  const name = nameOf(node);
  if (!name || SKIP.has(name) || /mso-list:\s*ignore/i.test(node.getAttribute("style") ?? "")) {
    return;
  }
  if (name === "br") {
    out.push({ text: "\n", style });
    return;
  }
  const own = styleOf(node, style);
  for (const child of node.childNodes) runsIn(child, own, out);
}

const ORDER = ["link", "strong", "emph", "underline", "strike", "highlight", "sub", "super", "raw"];
const WORD = /[\p{L}\p{N}]/u;

/** Runs of text as markup. */
function markup(runs) {
  // One space between words, none at the ends of lines.
  const list = [];
  let last = "\n";
  for (const run of runs) {
    const text = /\s/.test(last) ? run.text.replace(/^ /, "") : run.text;
    if (!text) continue;
    if (text === "\n" && list.length) {
      list.at(-1).text = list.at(-1).text.replace(/ $/, "");
    }
    list.push({ ...run, text });
    last = text.at(-1);
  }
  while (list.length && !list.at(-1).text.trim()) list.pop();
  while (list.length && !list[0].text.trim()) list.shift();
  if (list.length) list.at(-1).text = list.at(-1).text.trimEnd();

  let atStart = true;
  const plain = (group) =>
    group
      .map(({ text }) => {
        if (text === "\n") {
          atStart = true;
          return " \\\n";
        }
        const out = escaped(text, atStart);
        atStart = false;
        return out;
      })
      .join("");
  const nest = (group, names, before, after) => {
    if (!names.length) return plain(group);
    const [name, ...rest] = names;
    let out = "";
    for (let i = 0; i < group.length; ) {
      const value = group[i].style[name];
      let j = i + 1;
      while (j < group.length && group[j].style[name] === value) j++;
      const part = group.slice(i, j);
      const prev = i ? group[i - 1].text.at(-1) : before;
      const next = j < group.length ? group[j].text[0] : after;
      i = j;
      if (!value || !part.some((run) => run.text.trim())) {
        out += nest(part, rest, prev, next);
        continue;
      }
      // Spaces at the ends aren't bold.
      const [lead] = /^ */.exec(part[0].text);
      const [tail] = / *$/.exec(part.at(-1).text);
      part[0] = { ...part[0], text: part[0].text.slice(lead.length) };
      part[part.length - 1] = {
        ...part.at(-1),
        text: part.at(-1).text.replace(/ +$/, ""),
      };
      const text = part.map((run) => run.text).join("");
      atStart = false;
      out += lead + wrap(name, value, () => nest(part, rest, "", ""), text, prev, next, lead, tail);
      out += tail;
    }
    return out;
  };
  return nest(list, ORDER, "", "");
}

function wrap(name, value, inner, text, prev, next, lead, tail) {
  if (name === "raw") {
    const ticks = /`/.test(text) ? "```" : "`";
    return ticks === "`" ? `\`${text}\`` : `${ticks} ${text} ${ticks}`;
  }
  if (name === "link") {
    if (text === value && /^https?:/.test(value)) return value;
    return `#link(${JSON.stringify(value)})[${inner()}]`;
  }
  const beside =
    (!lead && WORD.test(prev ?? "") && WORD.test(text[0])) ||
    (!tail && WORD.test(next ?? "") && WORD.test(text.at(-1)));
  if (!beside && name === "strong") return `*${inner()}*`;
  if (!beside && name === "emph") return `_${inner()}_`;
  return `#${name}[${inner()}]`;
}

const indented = (text, by) => text.replace(/\n(?=[^\n])/g, `\n${by}`);

/** The blocks in `nodes`: { text, item } with `item` for those in a list. */
function blocksIn(nodes, style) {
  const out = [];
  let runs = [];
  const flush = () => {
    const text = markup(runs);
    if (text) out.push({ text });
    runs = [];
  };
  for (const node of nodes) {
    const name = nameOf(node);
    if (SKIP.has(name)) continue;
    const holdsBlocks = name && !BLOCKS.has(name) && hasBlocks(node);
    if (!BLOCKS.has(name) && !holdsBlocks) {
      runsIn(node, style, runs);
      continue;
    }
    flush();
    out.push(...block(node, name, style));
  }
  flush();
  return out;
}

const hasBlocks = (node) =>
  [...node.childNodes].some((n) => n.nodeType === 1 && (BLOCKS.has(nameOf(n)) || hasBlocks(n)));

function block(node, name, style) {
  const level = HEADING.exec(name)?.[1];
  const inside = [...node.childNodes];
  if (level) {
    // Headings are bold already.
    const runs = [];
    runsIn(node, style, runs);
    const text = markup(
      runs.map((r) => ({ text: r.text.replace("\n", " "), style: { ...r.style, strong: false } })),
    );
    return text ? [{ text: `${"=".repeat(+level)} ${text}` }] : [];
  }
  if (name === "hr") return [{ text: "#line(length: 100%)" }];
  if (name === "pre") {
    const text = node.textContent.replace(/\n$/, "");
    const lang = /lang(?:uage)?-([\w+#-]+)/.exec(
      [node, ...inside]
        .filter((n) => n.nodeType === 1)
        .map((n) => n.getAttribute("class") ?? "")
        .join(" "),
    );
    const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([t]) => t.length + 1)));
    return [{ text: `${fence}${lang?.[1] ?? ""}\n${text}\n${fence}` }];
  }
  if (name === "blockquote") {
    const text = join(blocksIn(inside, style));
    return text ? [{ text: `#quote(block: true)[\n  ${indented(text, "  ")}\n]` }] : [];
  }
  if (name === "ul" || name === "ol") {
    const marker = name === "ul" ? "-" : "+";
    return inside.flatMap((child) => {
      if (nameOf(child) === "li") return item(marker, blocksIn(child.childNodes, style));
      // Lists right in lists, as some editors have them.
      if (["ul", "ol"].includes(nameOf(child))) {
        return block(child, nameOf(child), style).map(({ text }) => ({
          text: `  ${indented(text, "  ")}`,
          item: true,
        }));
      }
      return [];
    });
  }
  if (name === "dl") {
    const out = [];
    let term = "";
    for (const child of inside) {
      if (nameOf(child) === "dt") term = join(blocksIn(child.childNodes, style));
      if (nameOf(child) === "dd") {
        const text = join(blocksIn(child.childNodes, style));
        out.push({ text: `/ ${term.replace(/:/g, "\\:")}: ${indented(text, "  ")}`, item: true });
      }
    }
    return out;
  }
  if (name === "table") return table(node, style);
  // Word's lists are paragraphs that say they're in one.
  const word = /mso-list:[^;]*level(\d)/i.exec(node.getAttribute("style") ?? "");
  if (word) {
    const marker = /^\W*\d+[.)]/.test(node.textContent.trim()) ? "+" : "-";
    const by = "  ".repeat(word[1] - 1);
    return item(marker, blocksIn(inside, styleOf(node, style))).map(({ text }) => ({
      text: by + indented(text, by),
      item: true,
    }));
  }
  return blocksIn(inside, name === "center" ? style : styleOf(node, style));
}

function item(marker, blocks) {
  return [{ text: `${marker} ${indented(join(blocks, true), "  ")}`, item: true }];
}

function table(node, style) {
  const rows = [];
  const find = (parent, head) => {
    for (const child of parent.childNodes) {
      const name = nameOf(child);
      if (["thead", "tbody", "tfoot"].includes(name)) find(child, name === "thead");
      if (name !== "tr") continue;
      const cells = [...child.childNodes].filter((n) => ["td", "th"].includes(nameOf(n)));
      if (cells.length) rows.push({ cells, head: head || cells.every((c) => nameOf(c) === "th") });
    }
  };
  find(node, false);
  if (!rows.length) return [];
  const span = (cell, name) => Math.max(1, +(cell.getAttribute(name) ?? 1) || 1);
  const width = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + span(c, "colspan"), 0)));
  const spans = rows.some((r) => r.cells.some((c) => span(c, "rowspan") > 1));
  const lines = rows.map(({ cells, head }) => {
    let used = 0;
    const list = cells.map((cell) => {
      const text = join(
        blocksIn(cell.childNodes, nameOf(cell) === "th" ? { ...style, strong: false } : style),
      );
      const [across, down] = [span(cell, "colspan"), span(cell, "rowspan")];
      used += across;
      const args = [across > 1 && `colspan: ${across}`, down > 1 && `rowspan: ${down}`];
      const named = args.filter(Boolean).join(", ");
      return named ? `table.cell(${named})[${text}]` : `[${text}]`;
    });
    if (!spans) for (; used < width; used++) list.push("[]");
    const line = list.join(", ");
    return head ? `  table.header(${line}),` : `  ${line},`;
  });
  return [{ text: `#table(\n  columns: ${width},\n${lines.join("\n")}\n)` }];
}

function join(blocks, tight = false) {
  let out = "";
  blocks.forEach((b, i) => {
    if (i) out += b.item && (tight || blocks[i - 1].item) ? "\n" : "\n\n";
    out += b.text;
  });
  return out;
}

/**
 * HTML as markup: { text, inline }, or null when it's only code, whose plain
 * text is as good.
 */
export function fromHtml(root) {
  const runs = [];
  runsIn(root, {}, runs);
  const said = runs.filter((run) => run.text.trim());
  if (!said.length || said.every((run) => run.style.raw)) return null;
  const blocks = blocksIn(root.childNodes, {});
  if (!blocks.length) return null;
  const inline =
    blocks.length === 1 && !/^(=+ |[-+/] |#(quote|table|line)\(|```)/.test(blocks[0].text);
  return { text: join(blocks), inline };
}

// ---------------------------------------------------------------------------
// Copying and pasting.

/** The marks that `pos` is in the text of, outermost first. */
const marksAround = (nodes, pos) => pathAt(nodes, pos).filter((n) => markName(n));

/** What closes the marks around `pos` and opens them again. */
function reopening(doc, nodes, pos) {
  const marks = marksAround(nodes, pos);
  return {
    close: marks
      .map((n) => doc.sliceString(markBody(n)[1], n.t))
      .reverse()
      .join(""),
    open: marks.map((n) => doc.sliceString(n.f, markBody(n)[0])).join(""),
  };
}

/** The selected source, with the markers that what's in it needs. */
export function copied(state, from, to) {
  const { doc } = state;
  const { nodes, layout, ready } = state.field(visualField);
  const text = (f, t) => doc.sliceString(f, t);
  if (!ready || layout.code.some(([f, t]) => f <= from && to <= t)) return text(from, to);
  for (const node of pathAt(nodes, from)) {
    // From the start of a heading or list item on to the next: that whole one.
    if ((node.k === "heading" || ITEMS.has(node.k)) && node.b[0] === from && to > node.t) {
      from = node.f;
      break;
    }
  }
  const cuts = [];
  let open = "";
  let close = "";
  for (const { node, f, t, b, mark } of pairs(nodes)) {
    if (from >= t || to <= f || (from <= f && to >= t)) continue;
    const starts = from >= b[0]; // in it, that is
    const ends = to <= b[1];
    if (!mark || (starts && ends && markName(node) === "link")) {
      if (!starts) cuts.push([f, b[0]]);
      if (!ends) cuts.push([b[1], t]);
    } else if (from >= b[1]) {
      cuts.push([b[1], t]);
    } else if (to <= b[0]) {
      cuts.push([f, b[0]]);
    } else {
      if (starts) open += text(f, b[0]);
      if (ends) close = text(b[1], t) + close;
    }
  }
  let out = "";
  let pos = from;
  for (const [f, t] of cuts.sort((a, b) => a[0] - b[0])) {
    if (f > pos) out += text(pos, Math.min(f, to));
    pos = Math.max(pos, t);
  }
  if (pos < to) out += text(pos, to);
  return open + out + close;
}

/** Brackets that don't belong together end the content they're pasted in. */
function sealed(text) {
  let depth = 0;
  for (const [c] of text.matchAll(/\\[^]|[[\]]/g)) {
    if (c === "[") depth++;
    if (c === "]" && --depth < 0) break;
  }
  return depth ? text.replace(/(?<!\\)[[\]]/g, "\\$&") : text;
}

/**
 * Pastes `text`, which is markup: a piece of a line when it's `inline`, and
 * otherwise blocks of their own. Null when nothing special is needed.
 */
export function pasteMarkup(state, text, inline) {
  const { main } = state.selection;
  if (!main.empty) {
    const cleared = state.update({ ...deleteSelected(state), filter: false });
    const spec = pasteMarkup(cleared.state, text, inline);
    const changes = cleared.changes.compose(cleared.state.changes(spec.changes));
    return { ...spec, changes };
  }
  const { doc } = state;
  const { nodes } = state.field(visualField);
  const pos = main.head;
  const path = pathAt(nodes, pos);
  if (path.some((n) => n.k === "call" || n.k === "content")) text = sealed(text);
  const inItem = path.findLast((n) => ITEMS.has(n.k));
  if (inline) {
    if (inItem) text = indented(text, indentOf(doc, inItem));
    return plan(state, { changes: { from: pos, insert: text }, selection: pos + text.length });
  }
  const [here] = textBlocks(state, pos, pos);
  const heading = path.findLast((n) => n.k === "heading");
  const start = heading?.b[0] ?? here?.f ?? pos;
  const end = heading?.b[1] ?? here?.t ?? pos;
  const hasBefore = doc.sliceString(start, pos).trim();
  const hasAfter = doc.sliceString(pos, end).trim();
  const isList = /^\s*[-+/] /.test(text);
  if (inItem && isList) {
    // More items beside this one, or in its place when it's empty.
    const by = " ".repeat(inItem.f - doc.lineAt(inItem.f).from);
    if (!doc.sliceString(...inItem.b).trim()) {
      const insert = indented(text, by);
      return plan(state, {
        changes: { from: inItem.f, to: inItem.t, insert },
        selection: inItem.f + insert.length,
      });
    }
    const insert = `\n${by}${indented(text, by)}`;
    return plan(state, {
      changes: { from: inItem.t, insert },
      selection: inItem.t + insert.length,
    });
  }
  const by = inItem ? indentOf(doc, inItem) : "";
  const { close, open } = reopening(doc, nodes, pos);
  const body = indented(text, by);
  let [from, to] = [pos, pos];
  if (!hasBefore) from = to = heading?.f ?? start;
  else if (!hasAfter) from = to = end;
  if (heading && !hasBefore && !hasAfter) to = heading.t;
  const before = !hasBefore ? "" : `${hasAfter ? close : ""}\n\n${by}`;
  const after = !hasAfter ? "" : `\n\n${by}${hasBefore ? open : ""}`;
  return plan(state, {
    changes: { from, to, insert: before + body + after },
    selection: from + before.length + body.length,
  });
}

/** Pastes plain text, which is source, as it is when it can be. */
export function pasteText(state, text) {
  const { main } = state.selection;
  const { nodes } = state.field(visualField);
  const path = pathAt(nodes, main.from);
  const lines = text.includes("\n");
  const inItem = path.some((n) => ITEMS.has(n.k));
  const held = path.some((n) => n.k === "call" || n.k === "content");
  const apart = /\n[ \t]*\n/.test(text) || /^\s*(=+|[-+/]) /m.test(text);
  if (lines && apart && (inItem || marksAround(nodes, main.from).length)) {
    return pasteMarkup(state, text.replace(/^\n+|\s+$/g, ""), false);
  }
  if ((lines && inItem) || (held && /[[\]]/.test(text))) return pasteMarkup(state, text, true);
  return null;
}

/** Whether the cursor is in something that's shown as it's written. */
function inSource(state) {
  const { from, to } = state.selection.main;
  const { layout } = state.field(visualField);
  return (
    layout.code.some(([f, t]) => f < from && to < t) ||
    layout.units.some((u) => u.kind === "raw" && u.f < from && to < u.t)
  );
}

/** Pastes what's on the clipboard, as markup when it has styles. */
export function pasteInto(event, view) {
  const { state } = view;
  const data = event.clipboardData;
  const { ready } = state.field(visualField);
  if (!data || !ready || inSource(state)) return false;
  const html = data.getData("text/html");
  const rich = html && fromHtml(new DOMParser().parseFromString(html, "text/html").body);
  const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
  const spec = rich ? pasteMarkup(state, rich.text, rich.inline) : pasteText(state, text);
  if (!spec) return false;
  event.preventDefault();
  view.dispatch({ ...spec, userEvent: "input.paste" });
  return true;
}

export const clipboard = [
  EditorView.clipboardOutputFilter.of((text, state) => {
    const { main } = state.selection;
    return state.selection.ranges.length === 1 && !main.empty
      ? copied(state, main.from, main.to)
      : text;
  }),
  EditorView.domEventHandlers({ paste: pasteInto }),
];
