// What `@` can refer to: the labels in the project's files, and the entries of its
// bibliographies. Read when they're asked for, and again only for files that changed.
import { startCompletion } from "@codemirror/autocomplete";

const LABEL = /<([\p{L}\p{N}_][\p{L}\p{N}_:.-]*)>/gu;

/** The labels in a Typst source: `{ name, kind, detail }`. */
export function labelsIn(text) {
  const labels = [];
  const lines = text.split("\n");
  let raw = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) raw = !raw;
    if (raw || /^\s*\/\//.test(line)) return;
    for (const match of line.matchAll(LABEL)) {
      const before = line.slice(0, match.index);
      if (/["`]/.test(before.slice(-1))) continue;
      labels.push({ name: match[1], ...describe(lines, i, before) });
    }
  });
  return labels;
}

/** What a label at the end of `before` is on: a heading, a figure or an equation. */
function describe(lines, index, before) {
  const heading = /^\s*=+\s+(.+?)\s*$/.exec(before);
  if (heading) return { kind: "Heading", detail: heading[1] };
  if (/\$\s*$/.test(before)) {
    const math = /\$([^$]*)\$\s*$/.exec(before)?.[1].trim();
    return { kind: "Equation", detail: math ?? "" };
  }
  // Up to where the call begins: its caption tells the most.
  for (let i = index; i >= Math.max(0, index - 40); i--) {
    if (!/#figure\b/.test(lines[i])) continue;
    const call = lines.slice(i, index + 1).join(" ");
    const caption = /caption:\s*\[((?:[^[\]]|\[[^\]]*\])*)\]/.exec(call)?.[1];
    return { kind: /table\(/.test(call) ? "Table" : "Figure", detail: caption ?? "" };
  }
  return { kind: "Label", detail: before.trim().slice(-40) };
}

/** The entries of a bibliography, BibTeX or Hayagriva YAML. */
export function entriesIn(text, name) {
  if (/\.bib$/i.test(name)) {
    return [...text.matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,/g)]
      .filter(([, type]) => !/^(comment|string|preamble)$/i.test(type))
      .map((match) => {
        const rest = text.slice(match.index, match.index + 1500).split(/\n@/)[0];
        const title = /\btitle\s*=\s*["{]+([^"}\n]+)/i.exec(rest)?.[1] ?? "";
        return { name: match[2], kind: "Source", detail: title };
      });
  }
  const entries = [];
  for (const block of text.split(/\n(?=\S)/)) {
    const key = /^([^\s:#][^:]*):\s*(?:\n|$)/.exec(block)?.[1];
    if (!key) continue;
    const title = /\n\s+title:\s*(?:value:\s*)?["']?([^\n"']+)/.exec(block)?.[1] ?? "";
    entries.push({ name: key.replace(/^["']|["']$/g, ""), kind: "Source", detail: title });
  }
  return entries;
}

/** Keeps the project's labels and sources; `all()` brings them up to date first. */
export function createRefs(workspace) {
  const read = new Map(); // path → { stamp, found }
  const { phone } = window.galley;

  async function foundIn(file) {
    const open = workspace.textOf(file.path);
    const stamp = open ?? `${file.modified} ${file.size}`;
    const known = read.get(file.path);
    if (known?.stamp === stamp) return known.found;
    const text = open ?? (await phone.readFile(file.path).catch(() => ""));
    const found = /\.typ$/i.test(file.name) ? labelsIn(text) : entriesIn(text, file.name);
    read.set(file.path, { stamp, found });
    return found;
  }

  async function all() {
    const files = workspace.project.files.filter(
      (f) => !f.is_dir && /\.(typ|bib|ya?ml)$/i.test(f.name) && f.size < 2e6,
    );
    // The open file's first: those are the likeliest.
    files.sort((a, b) => (b.path === workspace.activePath) - (a.path === workspace.activePath));
    const names = new Set();
    return (await Promise.all(files.map(foundIn)))
      .flat()
      .filter((ref) => !names.has(ref.name) && names.add(ref.name));
  }

  /** Completions after `@`. */
  async function complete(context) {
    const word = context.matchBefore(/@[\p{L}\p{N}_:.-]*/u);
    if (!word) return null;
    const before = context.state.sliceDoc(Math.max(0, word.from - 1), word.from);
    if (/[\p{L}\p{N}]/u.test(before)) return null; // an email address
    const refs = await all();
    if (context.aborted || !refs.length) return null;
    return {
      from: word.from,
      options: refs.map((ref) => ({
        label: `@${ref.name}`,
        symbol: ref.detail || ref.kind,
        type: "constant",
      })),
      validFor: /^@[\p{L}\p{N}_:.-]*$/u,
    };
  }

  return { all, complete, suggest: startCompletion };
}
