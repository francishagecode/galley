import {
  EditorState,
  EditorSelection,
  Compartment,
  Facet,
  Prec,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightWhitespace,
  drawSelection,
  dropCursor,
  rectangularSelection,
  scrollPastEnd,
} from "@codemirror/view";
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab, redo } from "@codemirror/commands"; // prettier-ignore
import {
  bracketMatching,
  codeFolding,
  foldable,
  foldedRanges,
  foldEffect,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  indentUnit,
} from "@codemirror/language";
import {
  acceptCompletion,
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from "@codemirror/autocomplete";
import { search, searchKeymap, searchPanelOpen, openSearchPanel } from "@codemirror/search";
import { setDiagnostics } from "@codemirror/lint";
import { cursorBlink } from "./blink.js";
import {
  changeCase,
  continueList,
  joinLines,
  leaveItem,
  openBlock,
  sortLines,
  spaceEquation,
  tidyEnds,
  toggleHeading,
  toggleList,
  toggleWrap,
  unspaceEquation,
} from "./editing.js";
import {
  typstFolding,
  typstIndent,
  typstLanguage,
  typstHighlightStyle,
  typstWysiwygPlugin,
} from "./typst-language.js";
import { knownCompletions, completionPlace } from "./typst-complete.js";
import { relativeLineNumbers } from "./line-numbers.js";
import { problemsBesideLines } from "./line-problems.js";
import { hideSignature } from "./signature.js";
import { swatches } from "./swatches.js";
import { todoMarks, todoTheme } from "./todos.js";
import { isCommanding, vimKeys, vimLoaded } from "./vim.js";
import { markedField } from "./marked.js";
import { pageMode } from "./page/mode.js";
import { referenceCompletions } from "./visual/actions.js";
import { visualMode } from "./visual/index.js";

// What the settings change. It's in a compartment, so it can be swapped at
// runtime without rebuilding the whole state.
const preferences = new Compartment();

// Whether a file is indented with tabs (or spaces: false) when it's opened, which goes
// before the setting; null if it isn't indented.
const indentation = StateField.define({
  create: ({ doc }) => usesTabs(doc),
  update: (value, tr) => (tr.docChanged && tr.isUserEvent("format") ? usesTabs(tr.newDoc) : value),
});

function usesTabs(doc) {
  let tabs = 0;
  for (const line of doc.iterLines(1, Math.min(doc.lines, 5000) + 1)) {
    if (line[0] === "\t") tabs++;
    else if (line.startsWith("  ")) tabs--;
  }
  return tabs ? tabs > 0 : null;
}
const vim = new Compartment();

// The settings a state was given last, to tell whether it's up to date: files
// that aren't showing keep the ones from when they were.
const preferencesKey = Facet.define({ combine: (values) => values[0] ?? "" });

// Whether a state holds something other than Typst: a bibliography, say.
const isPlain = Facet.define({ combine: (values) => values[0] ?? false });

/** The settings the editor depends on, with what they are when left out. */
const PREFERENCES = {
  lineNumbers: true,
  relativeLines: false, // counted from the cursor's
  tabSize: 2,
  indentWithTabs: false, // in files that aren't indented yet
  showSpaces: false,
  wordWrap: true,
  hangingIndent: true,
  activeLine: true,
  folding: true,
  closeBrackets: true,
  continueLists: true,
  suggestWhileTyping: true,
  scrollPastEnd: true,
  typewriter: false,
  cursorBlink: true,
  colorSwatches: true,
  dimOthers: false, // all but the paragraph at the cursor
  problemsBesideLines: false,
};

// What the text is shown as: its source, the way it reads, or not at all as it's on
// the pages (see visual/ and page/). Only Typst is anything but source.
const modeOf = (opts, plain) =>
  plain ? "source" : opts.page ? "page" : opts.visual ? "visual" : "source";

function keyOf(opts, plain) {
  const settings = opts.settings ?? {};
  const values = Object.keys(PREFERENCES).map((k) => settings[k] ?? PREFERENCES[k]);
  return JSON.stringify([...values, wantsVim(opts, plain), modeOf(opts, plain)]);
}

// Vim's keys are for source: they'd go through what the visual editor hides.
const wantsVim = (opts, plain) =>
  Boolean(opts.settings?.vimKeys && vimLoaded() && modeOf(opts, plain) === "source");
const vimExtension = (opts, plain) => (wantsVim(opts, plain) ? vimKeys() : []);

/** A key binding's `run` for a command from editing.js, which makes a transaction. */
const running = (command) => (view) => {
  const tr = command(view.state);
  if (tr) view.dispatch(tr);
  return Boolean(tr);
};

// Keeps the line that's written in the middle. Not when it's clicked on: the
// text moving from under the pointer would select some of it.
const typewriter = EditorState.transactionExtender.of((tr) => {
  const byKeyboard =
    tr.docChanged || (tr.isUserEvent("select") && !tr.isUserEvent("select.pointer"));
  if (!byKeyboard || !tr.scrollIntoView) return null;
  const { head } = tr.newSelection.main;
  return { effects: EditorView.scrollIntoView(head, { y: "center" }) };
});

// Marks the lines of the paragraph the cursor is in, for the others to be dimmed.
const inFocus = Decoration.line({ class: "cm-in-focus" });
const paragraphFocus = [
  EditorView.editorAttributes.of({ class: "cm-dims-others" }),
  ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = this.mark(view);
      }
      update({ docChanged, selectionSet, viewportChanged, view }) {
        if (docChanged || selectionSet || viewportChanged) this.decorations = this.mark(view);
      }
      mark({ state, viewport }) {
        const { doc, selection } = state;
        const { number } = doc.lineAt(selection.main.head);
        const least = doc.lineAt(viewport.from).number;
        const most = doc.lineAt(viewport.to).number;
        const written = (n) => n >= least && n <= most && doc.line(n).text.trim() !== "";
        let [first, last] = [number, number];
        if (written(number)) {
          while (written(first - 1)) first--;
          while (written(last + 1)) last++;
        }
        const lines = [];
        for (let n = first; n <= last; n++) lines.push(inFocus.range(doc.line(n).from));
        return Decoration.set(lines);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  ),
];

/** What the settings say about the text, however it's shown. */
const commonPreferences = (s, opts) => [
  EditorState.tabSize.of(s.tabSize),
  indentUnit.compute([indentation], (state) => {
    const tabs = state.field(indentation) ?? s.indentWithTabs;
    return tabs ? "\t" : " ".repeat(s.tabSize);
  }),
  s.closeBrackets ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
  s.typewriter ? typewriter : [],
  cursorBlink(s.cursorBlink),
  completing({
    activateOnTyping: s.suggestWhileTyping,
    // Asked before the preview compiles (see scheduleCompile in main.js),
    // which would have the question wait for it.
    activateOnTypingDelay: opts.touch ? 100 : 5,
  }),
];

/** What they say about source. */
const sourcePreferences = (s, plain) => [
  s.lineNumbers ? (s.relativeLines ? relativeLineNumbers : lineNumbers()) : [],
  s.folding ? foldGutter({ openText: "", closedText: "" }) : [],
  s.activeLine ? [highlightActiveLine(), highlightActiveLineGutter()] : [],
  bracketMatching(),
  indentOnInput(),
  s.showSpaces ? highlightWhitespace() : [],
  s.wordWrap ? EditorView.lineWrapping : [],
  s.hangingIndent ? EditorView.editorAttributes.of({ class: "cm-hangs" }) : [],
  s.closeBrackets && !plain ? [wrapOnType, blockKeys] : [],
  // Before the default Enter, but after picking a completion with it.
  s.continueLists && !plain ? listKeys : [],
  s.scrollPastEnd ? scrollPastEnd() : [],
  s.colorSwatches && !plain ? swatches : [],
  s.dimOthers ? paragraphFocus : [],
  s.problemsBesideLines ? problemsBesideLines : [],
  plain
    ? []
    : [
        typstFolding,
        typstIndent,
        typstWysiwygPlugin,
        syntaxHighlighting(typstHighlightStyle),
        todoMarks,
        todoTheme,
      ],
];

/**
 * What the settings decide. `opts.visual` is the visual editor's host (see
 * visual/state.js) to show the text the way it reads, or null for its source;
 * `opts.page` is the page editor's (see page/mode.js), when that shows it.
 */
function preferenceExtensions(opts, plain) {
  const s = { ...PREFERENCES, ...opts.settings };
  const mode = modeOf(opts, plain);
  return [
    preferencesKey.of(keyOf(opts, plain)),
    // Before the rest: what they do with a key goes before what's done in source.
    mode === "page" ? pageMode(opts.page) : [],
    mode === "visual" ? visualMode({ ...opts.visual, cellExtensions }) : [],
    commonPreferences(s, opts),
    mode === "source" ? sourcePreferences(s, plain) : EditorView.lineWrapping,
  ];
}

const listKeys = keymap.of([
  { key: "Enter", run: running(continueList) },
  { key: "Backspace", run: running(leaveItem) },
]);

// What has two ends is opened at both.
const blockKeys = keymap.of([
  { key: "Space", run: running(spaceEquation) },
  { key: "Backspace", run: running(unspaceEquation) },
  { key: "Enter", run: running(openBlock) },
]);

// Typing one of these with text selected puts it around the text.
const WRAPS = new Set(["*", "_", "`", "$"]);
const wrapOnType = EditorView.inputHandler.of((view, _from, _to, text) => {
  // A dead key shows its accent before the letter: that's no "`" yet.
  if (view.composing || view.compositionStarted) return false;
  if (!WRAPS.has(text) || view.state.selection.ranges.some((range) => range.empty)) return false;
  view.dispatch(
    view.state.changeByRange((range) => ({
      changes: [
        { from: range.from, insert: text },
        { from: range.to, insert: text },
      ],
      range: EditorSelection.range(range.anchor + 1, range.head + 1),
    })),
    { userEvent: "input.type" },
  );
  return true;
});

// Theme uses CSS variables so the page-level color-scheme switcher
// (theme-midnight / -carbon / -mariana / -monokai / -slate / -paper / -solar)
// retints the editor too — no second source of truth for colors. Borders,
// hovers and surfaces use the derived tokens from styles.css (--line, …).
const themedEditor = EditorView.theme(
  {
    "&": {
      backgroundColor: "var(--bg)",
      color: "var(--fg)",
      height: "100%",
      position: "relative",
    },
    ".cm-content": {
      maxWidth: "var(--ed-width)", // see textWidth in preferences.js
      caretColor: "var(--accent-text, var(--fg))",
      padding: "14px 16px 14px 4px",
    },
    "&.cm-dims-others .cm-line:not(.cm-in-focus)": { opacity: "0.35" },
    ".cm-gutters": {
      backgroundColor: "var(--bg)",
      color: "var(--fg-faint)",
      border: "none",
      paddingRight: "6px",
    },
    ".cm-highlightSpace": {
      backgroundImage:
        "radial-gradient(circle at 50% 55%, var(--fg-faint) 0.8px, transparent 1.3px)",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 6px 0 14px",
      fontVariantNumeric: "tabular-nums",
    },
    ".cm-activeLine": { backgroundColor: "var(--field)" },
    ".cm-activeLineGutter": {
      backgroundColor: "transparent",
      color: "var(--fg)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--accent-text, var(--accent))",
      borderLeftWidth: "2px",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "var(--accent-3) !important",
    },
    ".cm-matchingBracket, .cm-nonmatchingBracket": {
      backgroundColor: "var(--accent-2)",
      outline: "1px solid var(--accent-3)",
      borderRadius: "2px",
    },
    ".cm-tooltip.cm-tooltip-autocomplete": {
      backgroundColor: "var(--bg-elev)",
      border: "1px solid var(--line)",
      borderRadius: "10px",
      boxShadow: "var(--shadow-pop)",
      color: "var(--fg)",
      fontFamily: "var(--ed-font)",
      fontSize: "12.5px",
      padding: "4px",
      overflow: "hidden",
    },
    ".cm-tooltip.cm-tooltip-autocomplete > ul": {
      maxHeight: "280px",
      fontFamily: "inherit",
    },
    ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
      padding: "5px 8px",
      borderRadius: "6px",
      lineHeight: "1.35",
    },
    ".cm-tooltip-autocomplete ul li[aria-selected]": {
      backgroundColor: "var(--pressed)",
      color: "var(--fg)",
    },
    ".cm-completionLabel": { color: "var(--fg)" },
    ".cm-completionDetail": {
      color: "var(--fg-faint)",
      fontStyle: "normal",
      marginLeft: "12px",
    },
    ".cm-completionMatchedText": {
      textDecoration: "none",
      color: "var(--accent-text, var(--accent))",
      fontWeight: "600",
    },
    ".cm-completionIcon": {
      opacity: "0.85",
      width: "1.2em",
      paddingRight: "0.4em",
    },
    ".cm-foldGutter .cm-gutterElement": {
      width: "14px",
      padding: "0",
      cursor: "pointer",
    },
    ".cm-foldGutter span": {
      display: "block",
      height: "1lh",
      background: "currentColor",
      mask: "var(--fold-icon) center / 12px no-repeat",
      opacity: "0",
      transition: "opacity 0.12s ease",
    },
    ".cm-foldGutter span[title='Unfold line']": { opacity: "1", rotate: "-90deg" },
    ".cm-gutters:hover .cm-foldGutter span": { opacity: "1" },
    ".cm-foldPlaceholder": {
      margin: "0 4px",
      padding: "0 6px",
      border: "none",
      borderRadius: "var(--r-sm)",
      backgroundColor: "var(--chip)",
      color: "var(--fg-dim)",
    },
    ".cm-scroller": {
      // line-height comes from --ed-line via styles.css
      overflow: "auto",
    },
    ".cm-panels": {
      backgroundColor: "transparent",
      color: "var(--fg)",
      border: "none",
    },
    // Vim's mode, and what's typed after ":" or "/" (see vim.js).
    ".cm-vim-panel": {
      padding: "4px 14px",
      backgroundColor: "var(--bg)",
      borderTop: "1px solid var(--line)",
      color: "var(--fg-dim)",
      fontFamily: "var(--ed-font)",
      fontSize: "12px",
    },
    ".cm-vim-panel input": { color: "var(--fg)", font: "inherit" },
    ".cm-fat-cursor": {
      background: "var(--accent) !important",
      color: "var(--bg) !important",
    },
    "&:not(.cm-focused) .cm-fat-cursor": {
      background: "none !important",
      outline: "1px solid var(--accent) !important",
      color: "transparent !important",
    },
    ".cm-panels.cm-panels-top": {
      position: "absolute",
      top: "0 !important",
      marginTop: "10px",
      left: "auto",
      right: "14px",
      maxWidth: "calc(100% - 28px)",
      zIndex: "10",
      border: "none",
      backgroundColor: "transparent",
      pointerEvents: "none",
      width: "auto",
    },
    ".cm-panels.cm-panels-top > *": {
      pointerEvents: "auto",
    },
    ".cm-panel.cm-search": {
      padding: "12px 14px",
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "8px",
      boxSizing: "border-box",
      width: "520px",
      maxWidth: "100%",
      fontFamily: "var(--font-ui)",
      fontSize: "12px",
      backgroundColor: "var(--bg-elev)",
      border: "1px solid var(--line)",
      borderRadius: "var(--r-xl, 12px)",
      boxShadow: "var(--shadow-pop)",
    },
    ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": {
      margin: "0",
    },
    ".cm-search label": {
      color: "var(--fg-dim)",
      fontSize: "12px",
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      cursor: "pointer",
    },
    ".cm-search input[type=checkbox]": {
      accentColor: "var(--accent)",
    },
    ".cm-textfield": {
      boxSizing: "border-box",
      maxWidth: "100%",
      backgroundColor: "var(--field)",
      color: "var(--fg)",
      border: "1px solid var(--field-line)",
      borderRadius: "var(--r-md)",
      padding: "6px 10px",
      fontSize: "12.5px",
      fontFamily: "var(--ed-font)",
      outline: "none",
      minWidth: "240px",
      transition: "border-color 0.12s ease, box-shadow 0.12s ease",
    },
    ".cm-textfield:focus": {
      borderColor: "var(--accent)",
      boxShadow: "0 0 0 3px var(--accent-2)",
    },
    ".cm-button": {
      backgroundColor: "var(--field)",
      color: "var(--fg)",
      border: "1px solid var(--field-line)",
      borderRadius: "var(--r-md)",
      padding: "5px 10px",
      fontFamily: "var(--font-ui)",
      fontSize: "12px",
      fontWeight: "500",
      cursor: "pointer",
      backgroundImage: "none",
    },
    ".cm-button:hover": {
      backgroundColor: "var(--pressed)",
      borderColor: "var(--line-strong)",
    },
    ".cm-button:active": {
      backgroundColor: "var(--chip)",
      backgroundImage: "none",
    },
    ".cm-panel.cm-search [name=close]": {
      color: "var(--fg-dim)",
      fontSize: "16px",
      cursor: "pointer",
      background: "transparent",
      border: "none",
      padding: "0 4px",
    },
    ".cm-panel.cm-search [name=close]:hover": {
      color: "var(--fg)",
    },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)",
      borderRadius: "2px",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "color-mix(in srgb, var(--accent) 65%, transparent)",
    },
    // What the thing under the pointer is (see language.js).
    ".cm-tooltip.cm-tooltip-hover, .cm-tooltip.cm-completionInfo, .cm-tooltip.cm-signature": {
      backgroundColor: "var(--bg-elev)",
      border: "1px solid var(--line)",
      borderRadius: "var(--r-lg)",
      boxShadow: "var(--shadow-pop)",
      color: "var(--fg)",
    },
    ".cm-tooltip.cm-completionInfo": {
      padding: "8px 11px",
      maxWidth: "340px",
      fontFamily: "var(--font-ui)",
      fontSize: "12.5px",
      lineHeight: "1.5",
      color: "var(--fg-dim)",
    },
    ".cm-info": {
      padding: "7px 11px",
      maxWidth: "460px",
      maxHeight: "240px",
      overflow: "auto",
      fontFamily: "var(--font-ui)",
      fontSize: "12.5px",
      lineHeight: "1.5",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
    },
    ".cm-info.is-code": { fontFamily: "var(--ed-font)", fontSize: "12px" },
    ".cm-info.is-picture": { maxHeight: "none", color: "var(--fg-dim)", fontSize: "11.5px" },
    // Images can be drawn in black on nothing, so they're on paper here.
    ".cm-info.is-picture img": {
      display: "block",
      maxWidth: "240px",
      maxHeight: "180px",
      margin: "2px 0 6px",
      borderRadius: "var(--r-sm)",
      backgroundColor: "#fff",
    },
    // Compile errors and warnings (see showDiagnostics).
    ".cm-lintRange-error, .cm-lintRange-warning": {
      backgroundImage: "none",
      textDecoration: "underline wavy",
      textDecorationSkipInk: "none",
      textUnderlineOffset: "3px",
      textDecorationThickness: "1px",
    },
    ".cm-lintRange-error": { textDecorationColor: "var(--error)" },
    ".cm-lintRange-warning": { textDecorationColor: "var(--warn, #e0a84a)" },
    ".cm-tooltip.cm-tooltip-lint": {
      backgroundColor: "var(--bg-elev)",
      border: "1px solid var(--border)",
      borderRadius: "var(--r-md)",
      boxShadow: "0 10px 28px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.25)",
      color: "var(--fg)",
      padding: "2px",
      maxWidth: "520px",
    },
    ".cm-diagnostic": {
      padding: "5px 9px 5px 8px",
      fontFamily: "var(--font-ui)",
      fontSize: "12.5px",
      lineHeight: "1.45",
      whiteSpace: "pre-wrap",
    },
    ".cm-marked": {
      borderRadius: "4px",
      backgroundColor: "var(--accent-3)",
      boxDecorationBreak: "clone",
    },
    ".cm-diagnostic-error": { borderLeft: "3px solid var(--error)" },
    ".cm-diagnostic-warning": { borderLeft: "3px solid var(--warn, #e0a84a)" },
  },
  { dark: true },
);

// CodeMirror's keys for what are Galley's own commands (see commands.js), so that
// a command whose shortcut is changed doesn't keep its old one here.
const OWN_KEYS = new Set([
  ...["Mod-f", "Mod-d", "Mod-/", "Mod-i", "Mod-u", "Shift-Mod-k", "Mod-Alt-g"],
  ...["Alt-ArrowUp", "Alt-ArrowDown", "Shift-Alt-ArrowDown"],
  ...["Mod-Shift-l", "Mod-Alt-ArrowUp", "Mod-Alt-ArrowDown"],
]);
const notOurs = (bindings) => bindings.filter(({ key }) => !OWN_KEYS.has(key));

/** The list of what could be written, without keys: see `completionKeys`. */
const completing = (config) =>
  autocompletion({ ...config, defaultKeymap: false, closeOnBlur: true, icons: true });

// Completions get Enter, Tab and the arrows first while they show. On a phone Enter
// is for lines: there they're picked by touching them.
const completionKeys = ({ touch } = {}) =>
  Prec.highest(
    keymap.of([
      ...completionKeymap.filter(({ key }) => !touch || key !== "Enter"),
      // Outside of insert mode, Vim's Tab writes nothing.
      { key: "Tab", run: (view) => acceptCompletion(view) || isCommanding(view) },
      { key: "Escape", run: hideSignature },
    ]),
  );

const completeWith = (sources) =>
  EditorState.languageData.of(() => sources.map((autocomplete) => ({ autocomplete })));

/** What's known without asking the engine, which hasn't the text of a small editor. */
function typstCompletions({ state, pos, explicit }) {
  const place = completionPlace(state, pos, explicit);
  return place && knownCompletions(place);
}

/** For a small editor of part of the text, like a table's cell. */
export const cellExtensions = [
  drawSelection(),
  closeBrackets(),
  typstLanguage,
  completeWith([typstCompletions, referenceCompletions]),
  completing({ activateOnTyping: true }),
  completionKeys(),
  keymap.of([
    ...closeBracketsKeymap,
    ...defaultKeymap.filter(({ key }) => key !== "Mod-i"),
    ...historyKeymap.filter(({ key }) => key !== "Mod-u"),
  ]),
  themedEditor,
];

const typstExtensions = (opts) => [
  typstLanguage,
  completeWith([...(opts.complete ?? []), ...(opts.completions ?? [])]),
  opts.typstExtensions ?? [],
];

function buildExtensions(onChange, opts) {
  return [
    opts.extensions ?? [],
    vim.of(vimExtension(opts, opts.plain)),
    completionKeys(opts),
    isPlain.of(Boolean(opts.plain)),
    indentation,
    preferences.of(preferenceExtensions(opts, opts.plain)),
    // On a touch screen the system's own selection has handles and a menu.
    opts.touch ? [] : [drawSelection(), dropCursor()],
    // Alt and a click adds a cursor, and Alt and a drag selects a column.
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
    opts.touch ? [] : rectangularSelection(),
    history(),
    markedField,
    codeFolding({ placeholderText: "⋯" }),
    opts.plain ? [] : typstExtensions(opts),
    // The phone's search comes with its extensions.
    opts.touch ? [] : search({ top: true }),
    // What's found isn't left under the panel.
    EditorView.scrollMargins.of((view) => {
      const panel = searchPanelOpen(view.state) && view.dom.querySelector(".cm-search");
      return panel ? { top: panel.offsetHeight + 24 } : null;
    }),
    keymap.of([
      ...notOurs(searchKeymap),
      ...notOurs(defaultKeymap),
      ...historyKeymap,
      ...foldKeymap,
      { key: "Mod-Shift-z", run: redo }, // on Windows, where it's only Ctrl+Y
      indentWithTab,
    ]),
    themedEditor,
    opts.plain ? [] : (opts.proseExtensions ?? []),
    opts.domHandlers ? EditorView.domEventHandlers(opts.domHandlers) : [],
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange(update);
      if (update.docChanged || update.selectionSet) opts.onCursor?.(update);
    }),
  ];
}

/** `opts.undo` is what could be undone when this text was last open, as JSON. */
export function createEditorState(initialDoc, onChange, opts = {}) {
  const extensions = buildExtensions(onChange, opts);
  if (opts.undo) {
    const selection = EditorSelection.single(0).toJSON();
    try {
      const saved = { doc: initialDoc, selection, undo: opts.undo };
      return EditorState.fromJSON(saved, { extensions }, { undo: historyField });
    } catch (e) {
      console.warn("restoring what can be undone failed:", e);
    }
  }
  return EditorState.create({ doc: initialDoc, extensions });
}

export function createEditor(parent, initialDoc, onChange, opts = {}) {
  const state = createEditorState(initialDoc, onChange, opts);
  return new EditorView({ state, parent });
}

/**
 * Shows compile diagnostics (`{ from, to, severity, message }`, offsets into
 * the current text) as squiggles with hover messages, replacing earlier ones.
 */
export function showDiagnostics(view, diagnostics) {
  view.dispatch(setDiagnostics(view.state, diagnostics));
}

/** Brings the editor in line with the settings; cheap when it is already. */
export function applyPreferences(view, opts) {
  const plain = view.state.facet(isPlain);
  if (view.state.facet(preferencesKey) === keyOf(opts, plain)) return;
  const effects = [preferences.reconfigure(preferenceExtensions(opts, plain))];
  // Vim's have a mode to stay in, so they're only touched to turn them on or off.
  const vimIsOn = [vim.get(view.state)].flat().length > 0;
  if (vimIsOn !== wantsVim(opts, plain)) {
    effects.push(vim.reconfigure(vimExtension(opts, plain)));
  }
  view.dispatch({ effects });
}

function runAndFocus(view, tr) {
  if (tr) view.dispatch(tr);
  view.focus();
}

/** Puts markup around the selection (or the word at the cursor), or takes it off. */
export const wrapSelection = (view, prefix, suffix) =>
  runAndFocus(view, toggleWrap(view.state, prefix, suffix));

/** Makes the selected lines headings of `level`, or plain again. */
export const joinSelected = (view) => runAndFocus(view, joinLines(view.state));
export function tidyLines(view) {
  const tr = tidyEnds(view.state);
  if (tr) view.dispatch(tr);
}
export const sortSelected = (view) => runAndFocus(view, sortLines(view.state));
export const setCase = (view, to) => runAndFocus(view, changeCase(view.state, to));

/** Folds the innermost thing the cursor is in that isn't folded: a call, a section. */
export function foldHere(view) {
  const { state } = view;
  const { head } = state.selection.main;
  const folded = foldedRanges(state);
  // The empty lines at the end of a section are part of it, but aren't folded.
  let written = state.doc.lineAt(head);
  while (written.number > 1 && !written.text.trim()) written = state.doc.line(written.number - 1);
  const end = Math.min(head, written.to);
  for (let line = state.doc.lineAt(head); ; line = state.doc.line(line.number - 1)) {
    const range = foldable(state, line.from, line.to);
    let done = false;
    if (range)
      folded.between(range.from, range.from, (from) => void (done ||= from === range.from));
    const isHeading = /^\s*=+\s/.test(line.text);
    if (range && range.to >= (isHeading ? end : head) && !done) {
      // A cursor in what's folded would open it again.
      const selection = head > range.from ? { anchor: range.from } : undefined;
      view.dispatch({ effects: foldEffect.of(range), selection, scrollIntoView: true });
      return;
    }
    if (line.number === 1) return;
  }
}

export const setHeading = (view, level) => runAndFocus(view, toggleHeading(view.state, level));

/** Makes the selected lines items of a list with `marker`, or plain again. */
export const setList = (view, marker) => runAndFocus(view, toggleList(view.state, marker));

export function insertSnippet(view, snippet) {
  // `$|` marks the desired final cursor position. Optional.
  const cursorIdx = snippet.indexOf("$|");
  const text = cursorIdx === -1 ? snippet : snippet.replace("$|", "");
  const spec = view.state.changeByRange(({ from, to }) => ({
    changes: { from, to, insert: text },
    range: EditorSelection.cursor(from + (cursorIdx === -1 ? text.length : cursorIdx)),
  }));
  view.dispatch(spec);
  view.focus();
}

export function getDocText(view) {
  return view.state.doc.toString();
}

export function openFind(view) {
  openSearchPanel(view);
}

export function gotoOffset(view, offset, { focus = true } = {}) {
  const clamped = Math.max(0, Math.min(view.state.doc.length, offset));
  view.dispatch({
    selection: EditorSelection.cursor(clamped),
    effects: EditorView.scrollIntoView(clamped, { y: "center" }),
  });
  if (focus) view.focus();
}
