// The writing bar, over the keyboard: what's slow to type on a phone, one tap
// away. Its keys follow what the cursor is in (see context.js), holding one gives
// its variants, and completions take its place while there are any.
import {
  acceptCompletion,
  closeCompletion,
  completionStatus,
  currentCompletions,
  hasNextSnippetField,
  nextSnippetField,
  setSelectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { redo, redoDepth, toggleComment, undo, undoDepth } from "@codemirror/commands";
import { h } from "../dom.js";
import { contextAt } from "./context.js";
import * as edits from "./edits.js";
import { icon } from "./icons.js";
import { isInTable } from "./table.js";

const HOLD = 380; // ms until a key gives its variants

/** Runs one of edits.js in the editor; whether it did anything. */
export function run(view, edit, ...args) {
  const spec = edit(view.state, ...args);
  if (spec) view.dispatch(spec);
  return Boolean(spec);
}

const wrap = (before, after) => (view) => run(view, edits.toggleWrap, before, after);
const type = (text) => (view) => run(view, edits.typeText, text);
const heading = (level) => (view) => run(view, edits.setHeading, level);
const list = (marker) => (view) => run(view, edits.toggleList, marker);

/** Types `text` and offers what can follow it. */
const typeAndSuggest = (text) => (view) => {
  run(view, edits.typeText, text);
  startCompletion(view);
};

/** Past the closing bracket, quote or `$` the cursor is inside of. */
export function stepOut(state) {
  const { head } = state.selection.main;
  const text = state.doc.sliceString(head, Math.min(state.doc.length, head + 4000));
  const { mode } = contextAt(state);
  const math = mode === "math";
  // In prose, `a)` isn't the end of anything.
  const closers = mode === "prose" ? "]" : ")]}";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n" && text[i + 1] === "\n") break;
    if (mode === "prose" ? ch === "[" : "([{".includes(ch)) depth++;
    else if (closers.includes(ch) && --depth < 0) return move(head + i + 1);
    else if (ch === "$" && math && depth === 0) return move(head + i + 1);
  }
  return null;
  function move(anchor) {
    return { selection: { anchor }, scrollIntoView: true, userEvent: "select" };
  }
}

const KEYS = {
  bold: {
    icon: "bold",
    label: "Bold",
    run: wrap("*"),
    hold: [
      { icon: "italic", label: "Italic", run: wrap("_") },
      { icon: "underline", label: "Underline", run: wrap("#underline[", "]") },
      { icon: "strike", label: "Strikethrough", run: wrap("#strike[", "]") },
      { text: "x²", label: "Superscript", run: wrap("#super[", "]") },
      { text: "x₂", label: "Subscript", run: wrap("#sub[", "]") },
      { text: "Aʙ", label: "Small capitals", run: wrap("#smallcaps[", "]") },
      { text: "ab", label: "Highlight", className: "is-marked", run: wrap("#highlight[", "]") },
    ],
  },
  italic: { icon: "italic", label: "Italic", run: wrap("_") },
  underline: { icon: "underline", label: "Underline", run: wrap("#underline[", "]") },
  strike: { icon: "strike", label: "Strikethrough", run: wrap("#strike[", "]") },
  heading: {
    icon: "heading",
    label: "Heading",
    run: (view) => run(view, edits.cycleHeading),
    hold: [
      { text: "H1", label: "Heading 1", run: heading(1) },
      { text: "H2", label: "Heading 2", run: heading(2) },
      { text: "H3", label: "Heading 3", run: heading(3) },
      { text: "H4", label: "Heading 4", run: heading(4) },
      { icon: "type", label: "Plain text", run: heading(0) },
    ],
  },
  list: {
    icon: "list",
    label: "List",
    run: list("-"),
    hold: [
      { icon: "list", label: "Bullets", run: list("-") },
      { icon: "numbers", label: "Numbers", run: list("+") },
      { text: "/ a:", label: "Terms", run: list("/") },
    ],
  },
  indent: { icon: "indent", label: "Indent", run: (view) => run(view, edits.indentLines, 1) },
  outdent: { icon: "outdent", label: "Outdent", run: (view) => run(view, edits.indentLines, -1) },
  itemUp: { icon: "arrowUp", label: "Move up", run: (view) => run(view, edits.moveBlock, -1) },
  itemDown: { icon: "arrowDown", label: "Move down", run: (view) => run(view, edits.moveBlock, 1) },
  hash: { text: "#", label: "Function", run: typeAndSuggest("#") },
  at: { icon: "at", label: "Reference", run: typeAndSuggest("@") },
  math: {
    text: "$x$",
    label: "Math",
    run: wrap("$"),
    hold: [
      { text: "$x$", label: "In the text", run: wrap("$") },
      {
        icon: "sigma",
        label: "On its own line",
        run: (view) => run(view, edits.insertBlock, "$ | $"),
      },
    ],
  },
  code: {
    icon: "code",
    label: "Code",
    run: wrap("`"),
    hold: [
      { icon: "code", label: "In the text", run: wrap("`") },
      {
        icon: "codeblock",
        label: "Code block",
        run: (view) => run(view, edits.insertBlock, "```\n|\n```"),
      },
    ],
  },
  link: { icon: "link", label: "Link", run: "link" },
  quote: { icon: "quote", label: "Quote", run: wrap("#quote(block: true)[", "]") },
  comment: { icon: "comment", label: "Comment out", run: (view) => toggleComment(view) },
  case: { icon: "case", label: "Change case", run: (view) => run(view, edits.cycleCase) },
  select: {
    icon: "select",
    label: "Select more",
    run: (view) => run(view, edits.expandSelection),
  },
  dash: {
    text: "–",
    label: "Dash",
    run: type("--"),
    hold: [
      { text: "–", label: "En dash", run: type("--") },
      { text: "—", label: "Em dash", run: type("---") },
      { text: "…", label: "Ellipsis", run: type("...") },
      { text: "␣", label: "Space that doesn't break", run: type("~") },
      { text: "°", label: "Degree", run: type("°") },
      { text: "§", label: "Section", run: type("§") },
      { text: "↵", label: "Line break", run: type(" \\\n") },
    ],
  },
  block: { icon: "block", label: "This block", run: "block" },
  trackpad: { icon: "trackpad", label: "Move the cursor: drag", pad: true },
  greek: { text: "αβγ", label: "Symbols", run: "symbols" },
};

/** Keys that type what they show; `|` is the cursor. */
const typed = (text, shown = text.replace("|", ""), hold) => ({
  text: shown,
  label: shown,
  run: type(text),
  hold: hold?.map((t) => (Array.isArray(t) ? typed(...t) : typed(t))),
});

const ROWS = {
  prose: [
    ...["bold", "italic", "heading", "list", "hash", "math", "at", "link", "dash"],
    ...["block", "select", "code", "trackpad"],
  ],
  heading: ["heading", "italic", "math", "at", "block", "dash", "select", "trackpad"],
  list: [
    ...["indent", "outdent", "itemUp", "itemDown", "bold", "italic", "list", "math", "hash"],
    ...["at", "link", "dash", "block", "trackpad"],
  ],
  math: [
    typed("^|", "x²", [
      ["^(|)", "xⁿ"],
      ["^2", "²"],
      ["^(-1)", "⁻¹"],
    ]),
    typed("_|", "x₁", [
      ["_(|)", "xₙ"],
      ["_0", "₀"],
      ["_1", "₁"],
    ]),
    typed("(|)", "( )", [
      ["[|]", "[ ]"],
      ["{|}", "{ }"],
      ["abs(|)", "|x|"],
      ["norm(|)", "‖x‖"],
    ]),
    typed("/", "/", [["frac(|, )", "a⁄b"]]),
    typed("sqrt(|)", "√", [["root(3, |)", "∛"]]),
    typed("= ", "=", [
      ["!= ", "≠"],
      ["<= ", "≤"],
      [">= ", "≥"],
      ["approx ", "≈"],
      ["equiv ", "≡"],
    ]),
    "greek",
    typed("sum_(|)^() ", "∑", [
      ["product_(|)^() ", "∏"],
      ["union.big_(|) ", "⋃"],
    ]),
    typed("integral_(|)^() ", "∫", [
      ["integral.double ", "∬"],
      ["integral.cont ", "∮"],
    ]),
    typed("-> ", "→", [
      ["=> ", "⇒"],
      ["<=> ", "⇔"],
      ["|-> ", "↦"],
    ]),
    typed("& ", "&"),
    typed("\\\n", "↵"),
    typed('"|"', "“ ”"),
    typed("mat(|)", "▦", [
      ["vec(|)", "⋮"],
      ["cases(|)", "{⋮"],
    ]),
    "trackpad",
  ],
  code: [
    typed("(|)", "( )"),
    typed("[|]", "[ ]"),
    typed('"|"', "“ ”"),
    typed(": ", ":"),
    typed(", ", ","),
    typed("{|}", "{ }"),
    typed(" = ", "="),
    typed("#", "#"),
    typed(".", "."),
    typed(" => ", "=>"),
    typed("-", "-"),
    typed("$|$", "$"),
    "select",
    "comment",
    "trackpad",
  ],
  raw: [
    ...["(|)", "[|]", "{|}", '"|"', "'|'", ";", ":", "=", "<", ">", "/", "\\", "|"].map((t) =>
      t === "|" ? { text: "|", label: "|", run: (view) => insertText(view, "|") } : typed(t),
    ),
    ...["indent", "outdent", "trackpad"],
  ],
  comment: ["comment", "select", "block", "trackpad"],
  selection: [
    ...["bold", "italic", "underline", "strike", "link", "math", "code", "quote", "case"],
    ...["select", "list", "heading", "comment"],
  ],
};
ROWS.string = ["trackpad"];

function insertText(view, text) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
}

/**
 * Builds the bar for `view`. `actions` are the keys that need more than the
 * editor: `insert`, `link`, `table`, `block`, `symbols`, `togglePreview` and `peek(on)`.
 */
export function createBar({ view, actions, haptic }) {
  const keysEl = h("div", { class: "bar-keys", role: "toolbar", "aria-label": "Formatting" });
  const chipsEl = h("div", { class: "bar-chips", hidden: true });
  const insertKey = plainKey("plus", "Insert", () => actions.insert());
  insertKey.classList.add("is-insert");
  const undoKey = keyEl({
    icon: "undo",
    label: "Undo",
    run: undo,
    hold: [{ icon: "redo", label: "Redo", run: redo }],
  });
  const eyeKey = plainKey("eye", "Show the page: hold to peek", () => actions.togglePreview());
  peekWhileHeld(eyeKey);
  const el = h("div", { class: "writing-bar" }, insertKey, keysEl, chipsEl, undoKey, eyeKey);

  // Taps leave the keyboard, and so the cursor, where they are.
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("contextmenu", (e) => e.preventDefault());

  function plainKey(name, label, action) {
    return h(
      "button",
      {
        type: "button",
        class: "key",
        tabIndex: -1,
        "aria-label": label,
        on: { click: () => (haptic(), action()) },
      },
      icon(name),
    );
  }

  function perform(key) {
    haptic();
    if (typeof key.run === "string") actions[key.run]();
    else key.run(view);
  }

  function keyEl(key) {
    const button = h(
      "button",
      {
        type: "button",
        class: `key${key.text ? " is-text" : ""}${key.hold ? " has-more" : ""} ${key.className ?? ""}`,
        tabIndex: -1,
        "aria-label": key.label,
      },
      key.icon ? icon(key.icon) : h("span", {}, key.text),
    );
    if (key.pad) return trackpad(button);
    let held = false;
    button.addEventListener("click", () => {
      if (!held) perform(key);
      held = false;
    });
    if (key.hold) onHold(button, (e) => ((held = true), showVariants(button, key.hold, e)));
    return button;
  }

  /** Calls `fn` when `button` is held rather than tapped or used to scroll. */
  function onHold(button, fn) {
    let timer = null;
    let from = null;
    const stop = () => clearTimeout(timer);
    button.addEventListener("pointerdown", (e) => {
      from = { x: e.clientX, y: e.clientY };
      timer = setTimeout(() => {
        haptic("hold");
        fn(e);
      }, HOLD);
    });
    button.addEventListener("pointermove", (e) => {
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) stop();
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
      button.addEventListener(type, stop);
    }
  }

  /** The variants of a held key, over it: slide to one and let go, or tap it. */
  function showVariants(button, variants, down) {
    const options = variants.map((variant) => {
      const option = h(
        "button",
        {
          type: "button",
          class: `key${variant.text ? " is-text" : ""} ${variant.className ?? ""}`,
          tabIndex: -1,
          "aria-label": variant.label,
        },
        variant.icon ? icon(variant.icon) : h("span", {}, variant.text),
      );
      return { option, variant };
    });
    const name = h("div", { class: "variants-name" });
    const pop = h(
      "div",
      { class: "variants", role: "menu" },
      name,
      h("div", { class: "variants-keys" }, ...options.map(({ option }) => option)),
    );
    pop.addEventListener("mousedown", (e) => e.preventDefault());
    document.body.append(pop);
    button.classList.add("is-held");
    const box = button.getBoundingClientRect();
    const width = pop.offsetWidth;
    const left = Math.max(
      8,
      Math.min(innerWidth - width - 8, box.left + box.width / 2 - width / 2),
    );
    pop.style.left = `${left}px`;
    pop.style.top = `${box.top - pop.offsetHeight - 6}px`;

    let over = null;
    let sliding = true;
    const mark = (next) => {
      if (next === over) return;
      over = next;
      for (const { option } of options) option.classList.toggle("is-over", option === over?.option);
      name.textContent = over?.variant.label ?? "";
      if (over) haptic();
    };
    const at = (e) => {
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest(".variants .key");
      return options.find(({ option }) => option === target) ?? null;
    };
    const choose = (found) => {
      close();
      if (found) perform(found.variant);
    };
    const onMove = (e) => sliding && e.pointerId === down.pointerId && mark(at(e));
    const onUp = (e) => {
      if (!sliding || e.pointerId !== down.pointerId) return;
      sliding = false;
      const found = at(e);
      if (found) choose(found);
    };
    const onDown = (e) => !pop.contains(e.target) && close();
    const noScroll = (e) => e.preventDefault();
    function close() {
      pop.remove();
      button.classList.remove("is-held");
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("touchmove", noScroll);
    }
    for (const found of options) found.option.addEventListener("click", () => choose(found));
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("touchmove", noScroll, { passive: false });
    mark(null);
    name.textContent = "\u00a0";
  }

  /** Dragging on the key moves the cursor, a step for every few pixels. */
  function trackpad(button) {
    button.classList.add("is-pad");
    let last = null;
    button.addEventListener("pointerdown", (e) => {
      last = { x: e.clientX, y: e.clientY };
      button.setPointerCapture(e.pointerId);
      button.classList.add("is-held");
      haptic("hold");
    });
    button.addEventListener("pointermove", (e) => {
      if (!last) return;
      const dx = Math.trunc((e.clientX - last.x) / 9);
      const dy = Math.trunc((e.clientY - last.y) / 22);
      if (!dx && !dy) return;
      if (dx) last.x += dx * 9;
      if (dy) last.y += dy * 22;
      moveCursor(dx, dy);
      haptic("move");
    });
    const end = () => {
      last = null;
      button.classList.remove("is-held");
    };
    button.addEventListener("pointerup", end);
    button.addEventListener("pointercancel", end);
    return button;
  }

  function moveCursor(dx, dy) {
    let range = view.state.selection.main;
    for (let i = 0; i < Math.abs(dy); i++) range = view.moveVertically(range, dy > 0);
    for (let i = 0; i < Math.abs(dx); i++) range = view.moveByChar(range, dx > 0);
    view.dispatch({
      selection: { anchor: range.head },
      scrollIntoView: true,
      userEvent: "select",
    });
  }

  function peekWhileHeld(button) {
    let peeking = false;
    onHold(button, () => {
      peeking = true;
      actions.peek(true);
    });
    const end = () => {
      if (!peeking) return;
      actions.peek(false);
      setTimeout(() => (peeking = false));
    };
    button.addEventListener("pointerup", end);
    button.addEventListener("pointercancel", end);
    button.addEventListener("click", (e) => peeking && e.stopImmediatePropagation(), true);
  }

  /* ----- What it shows ----- */

  let shownRow = "";

  function rowFor(state) {
    const { mode, heading: level, list: marker } = contextAt(state);
    if (!state.selection.main.empty && (mode === "prose" || mode === "math")) return "selection";
    if (mode !== "prose") return mode;
    return level ? "heading" : marker ? "list" : "prose";
  }

  function showRow(name) {
    if (name === shownRow) return;
    shownRow = name;
    keysEl.replaceChildren(
      ...ROWS[name].map((key) => keyEl(typeof key === "string" ? KEYS[key] : key)),
    );
    keysEl.scrollLeft = 0;
  }

  // Leaving brackets, or a snippet's next blank: there's no Tab on the keyboard.
  const nextKey = h(
    "button",
    {
      type: "button",
      class: "key is-next",
      tabIndex: -1,
      "aria-label": "Next",
      on: {
        click() {
          haptic();
          if (!nextSnippetField(view)) run(view, stepOut);
        },
      },
    },
    icon("indent"),
  );

  const tableKey = plainKey("table", "Edit the table", () => actions.table());
  tableKey.classList.add("is-context");

  function showChips(state) {
    const options = completionStatus(state) === "active" ? currentCompletions(state) : [];
    const on = options.length > 0;
    chipsEl.hidden = !on;
    keysEl.hidden = on;
    if (!on) return;
    chipsEl.replaceChildren(
      ...options.slice(0, 24).map((option, i) =>
        h(
          "button",
          {
            type: "button",
            class: "bar-chip",
            tabIndex: -1,
            on: {
              click() {
                haptic();
                view.dispatch({ effects: setSelectedCompletion(i) });
                acceptCompletion(view);
              },
            },
          },
          h("span", {}, option.displayLabel ?? option.label),
          option.symbol && h("i", {}, option.symbol),
        ),
      ),
      h(
        "button",
        {
          type: "button",
          class: "bar-chip is-close",
          tabIndex: -1,
          "aria-label": "No suggestions",
          on: { click: () => closeCompletion(view) },
        },
        icon("close"),
      ),
    );
    chipsEl.scrollLeft = 0;
  }

  let queued = false;
  /** Brings the keys in line with the cursor, once per frame. */
  function update() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const { state } = view;
      showRow(rowFor(state));
      showChips(state);
      undoKey.disabled = undoDepth(state) === 0 && redoDepth(state) === 0;
      const leave = hasNextSnippetField(state) || (state.selection.main.empty && stepOut(state));
      if (!leave) nextKey.remove();
      else if (nextKey.parentElement !== keysEl || keysEl.firstChild !== nextKey) {
        keysEl.prepend(nextKey);
      }
      if (!isInTable(state)) tableKey.remove();
      else if (tableKey.parentElement !== keysEl) {
        if (leave) nextKey.after(tableKey);
        else keysEl.prepend(tableKey);
      }
    });
  }

  return { el, update, eyeKey };
}
