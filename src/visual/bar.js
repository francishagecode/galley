// The small bar beside what the cursor is on: the address of a link, what a
// reference is to, the source of a figure. And the live picture under an
// equation while it's written.
import { EditorSelection } from "@codemirror/state";
import { EditorView, showTooltip } from "@codemirror/view";
import { openUnit, plan, selectedUnit, unwrap } from "./edits.js";
import { setMark } from "./format.js";
import { planned, visualField, visualHost } from "./state.js";
import { markBody, markName, namedArg, pathAt, positional } from "./tree.js";
import { picture } from "./widgets.js";

/** What there is a bar for now: { kind, at, unit or node }. */
function subject(state) {
  const value = state.field(visualField);
  if (!value.fresh) return null;
  const { main } = state.selection;
  const unit = selectedUnit(state);
  if (unit && unit.kind !== "table") return { kind: "unit", at: unit.f, unit };
  const open = value.layout.units.find(
    (u) => u.kind === "math" && value.layout.code.some(([f, t]) => f === u.f && t === u.t),
  );
  if (open) return { kind: "math", at: open.f, unit: open };
  const link = pathAt(value.nodes, main.head).findLast((n) => markName(n) === "link");
  if (link && main.head < link.t && main.from >= link.f && main.to <= link.t) {
    return { kind: "link", at: link.f, node: link };
  }
  return null;
}

const keyOf = (s) => (s ? `${s.kind} ${s.at} ${s.unit?.kind ?? ""}` : "");

export const bars = showTooltip.compute([visualField, "selection"], (state) => {
  const about = subject(state);
  if (!about) return null;
  const math = about.kind === "math";
  return { pos: about.at, above: !math, strictSide: math, create: math ? preview : bar };
});

function preview(view) {
  const dom = document.createElement("div");
  dom.className = "cm-v-preview";
  let shown = null;
  const show = (state) => {
    const about = subject(state);
    if (about?.kind !== "math") return;
    const { node } = about.unit;
    const { frag } = state.field(visualField).fragments.get(`${node.f},${node.t}`) ?? {};
    if (!frag?.svg || frag.hash === shown) return;
    shown = frag.hash;
    dom.replaceChildren(picture(frag, true));
  };
  show(view.state);
  return { dom, update: (update) => show(update.state) };
}

function bar(view) {
  const dom = document.createElement("div");
  dom.className = "cm-v-bar cm-v-float";
  dom.addEventListener("mousedown", (e) => {
    if (!e.target.closest("input, select")) e.preventDefault();
  });
  let key = "";
  const show = (state) => {
    const about = subject(state);
    const next = keyOf(about);
    if (next === key || !about) return;
    key = next;
    dom.replaceChildren(
      ...(about.kind === "link" ? linkBar(view, about.node) : unitBar(view, about.unit)),
    );
  };
  show(view.state);
  return { dom, update: (update) => show(update.state) };
}

const button = (text, run, title = "") => {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (title) b.title = title;
  b.addEventListener("click", run);
  return b;
};

function field(value, label, done) {
  const input = document.createElement("input");
  input.value = value;
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  input.placeholder = label;
  let last = value;
  const save = () => {
    if (input.value !== last) done((last = input.value.trim()));
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      if (e.key === "Enter") save();
      else input.value = last;
      input.dispatchEvent(new CustomEvent("leave"));
    }
  });
  input.addEventListener("change", save);
  return input;
}

const separator = () => document.createElement("i");

const change = (view, changes, selection) => {
  view.dispatch({
    changes,
    ...(selection && { selection }),
    annotations: planned.of(true),
    userEvent: "input",
  });
};

function linkBar(view, node) {
  const current = () =>
    pathAt(view.state.field(visualField).nodes, view.state.selection.main.head).findLast(
      (n) => markName(n) === "link",
    ) ?? node;
  const [to] = positional(node);
  const input = field(to?.k === "str" ? to.s : "", "Address", (value) => {
    const [arg] = positional(current());
    change(view, { from: arg.v[0], to: arg.v[1], insert: JSON.stringify(value) });
  });
  input.addEventListener("leave", () => view.focus());
  return [
    input,
    button("Open", () => view.state.facet(visualHost).open?.({ link: input.value })),
    button("Unlink", () => {
      const [f, t] = markBody(current());
      const spec = setMark(view.state, "link", null, f, t);
      if (spec) view.dispatch(spec);
      view.focus();
    }),
  ];
}

const SOURCE = "Edit the source (Enter)";

function unitBar(view, unit) {
  const { state } = view;
  const { node, kind } = unit;
  const now = () => selectedUnit(view.state) ?? unit;
  const source = button(
    kind === "comment" ? "Edit" : "Edit source",
    () => {
      view.dispatch(openUnit(now()));
      view.focus();
    },
    SOURCE,
  );
  const remove = button("Delete", () => {
    view.dispatch(
      plan(view.state, {
        changes: { from: now().f, to: now().t },
        selection: now().f,
        event: "delete",
      }),
    );
    view.focus();
  });
  const items = [];
  if (kind === "label" || kind === "ref") {
    const names = state.facet(visualHost).labels?.() ?? [];
    if (kind === "ref") items.push(choice(view, node, names, now));
    else {
      const input = field(node.s, "Name", (value) => {
        const name = value.replace(/[^\p{L}\p{N}_.:-]/gu, "-");
        const { f, t } = now();
        if (name)
          change(
            view,
            { from: f, to: t, insert: `<${name}>` },
            EditorSelection.range(f, f + name.length + 2),
          );
      });
      input.addEventListener("leave", () => view.focus());
      items.push(input);
    }
  }
  if (kind === "include") {
    items.push(button("Open", () => state.facet(visualHost).open?.({ file: node.s })));
  }
  const image = imageIn(node);
  if (image) items.push(...sizes(view, image, now));
  if (kind === "figure" && !namedArg(node, "caption")) {
    items.push(
      button("Add a caption", () => {
        const { node: figure } = now();
        const [body] = positional(figure);
        const insert = ", caption: []";
        change(view, { from: body.t, insert }, EditorSelection.cursor(body.t + insert.length - 1));
        view.focus();
      }),
    );
  }
  if (image && kind === "call") {
    items.push(
      button("Add a caption", () => {
        const { f, node: call } = now();
        const code = view.state.doc.sliceString(call.f + 1, call.t);
        const insert = `#figure(${code}, caption: [])`;
        change(
          view,
          { from: f, to: call.t, insert },
          EditorSelection.cursor(f + insert.length - 2),
        );
        view.focus();
      }),
    );
  }
  if ((kind === "wrap" || kind === "box") && node.k === "call") {
    items.push(
      button("Remove the box", () => {
        view.dispatch(unwrap(view.state, now().node, now().f));
        view.focus();
      }),
    );
  }
  if (items.length) items.push(separator());
  return [...items, source, remove];
}

/** What a reference is to, from the names there are. */
function choice(view, node, names, now) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Refers to");
  const all = names.some((n) => n.name === node.s) ? names : [{ name: node.s }, ...names];
  for (const { name, detail } of all) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = detail ? `${name} — ${detail}` : name;
    select.append(option);
  }
  select.value = node.s;
  select.addEventListener("change", () => {
    const { f, t } = now();
    const insert = `@${select.value}`;
    change(
      view,
      { from: f, to: Math.min(t, f + node.s.length + 1), insert },
      EditorSelection.range(f, f + insert.length),
    );
    view.focus();
  });
  return select;
}

function imageIn(node) {
  if (node.k !== "call") return null;
  if (node.s === "image") return node;
  const [body] = positional(node);
  return node.s === "figure" && body?.c?.s === "image" ? body.c : null;
}

function sizes(view, image, now) {
  const width = namedArg(image, "width");
  return ["25%", "50%", "75%", "100%"].map((size) => {
    const b = button(
      size,
      () => {
        const unit = now();
        const call = imageIn(unit.node);
        const old = namedArg(call, "width");
        const [path] = positional(call);
        const changes = old
          ? { from: old.v[0], to: old.v[1], insert: size }
          : { from: path.t, insert: `, width: ${size}` };
        const set = view.state.changes(changes);
        change(view, set, EditorSelection.range(unit.f, set.mapPos(unit.t, 1)));
      },
      "Width, of the page's text",
    );
    b.classList.toggle("is-on", width?.s === size);
    return b;
  });
}

export const barTheme = EditorView.baseTheme({
  ".cm-tooltip:has(> .cm-v-float), .cm-tooltip:has(> .cm-v-preview), .cm-tooltip.cm-v-float, .cm-tooltip.cm-v-preview":
    { border: "none", background: "none" },
});
