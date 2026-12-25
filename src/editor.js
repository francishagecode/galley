import { EditorState, EditorSelection, Compartment } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab } from "@codemirror/commands"; // prettier-ignore
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
  indentUnit,
} from "@codemirror/language";
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from "@codemirror/autocomplete";
import { search, searchKeymap, searchPanelOpen, openSearchPanel } from "@codemirror/search";
import { setDiagnostics } from "@codemirror/lint";
import { markedField } from "./marked.js";
import { typstCompletions } from "./typst-complete.js";
import { typstLanguage, typstHighlightStyle, typstWysiwygPlugin } from "./typst-language.js";
import { pageMode } from "./page/mode.js";
import { referenceCompletions } from "./visual/actions.js";
import { visualMode } from "./visual/index.js";

// Holds what depends on the settings, to swap it at runtime without rebuilding
// the whole state.
const settingsCompartment = new Compartment();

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
      caretColor: "var(--accent-text, var(--fg))",
      padding: "14px 16px 14px 4px",
    },
    ".cm-gutters": {
      backgroundColor: "var(--bg)",
      color: "var(--fg-faint)",
      border: "none",
      paddingRight: "6px",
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
    ".cm-scroller": {
      // line-height comes from --ed-line via styles.css
      overflow: "auto",
    },
    ".cm-panels": {
      backgroundColor: "transparent",
      color: "var(--fg)",
      border: "none",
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

// Ctrl+I and Ctrl+U are for italic and underlined text.
const commandKeys = [...defaultKeymap, ...historyKeymap].filter(
  ({ key }) => key !== "Mod-i" && key !== "Mod-u",
);

/** What a small editor for part of the text has in common with the main one. */
const shared = (opts = {}) => [
  // On a touch screen the system's own selection has handles and a menu.
  opts.touch ? [] : drawSelection(),
  closeBrackets(),
  typstLanguage,
  autocompletion({
    override: [typstCompletions, ...(opts.completions ?? [referenceCompletions])],
    activateOnTyping: true,
    // On a phone Enter is for lines: completions are picked by touching them.
    defaultKeymap: !opts.touch,
    closeOnBlur: true,
    icons: true,
  }),
  themedEditor,
];

export const cellExtensions = [shared(), keymap.of([...closeBracketsKeymap, ...commandKeys])];

/**
 * What the settings decide. `opts.visual` is the visual editor's host (see
 * visual/state.js) to show the text the way it reads, or null for its source;
 * `opts.page` is the page editor's (see page/mode.js), when that shows it.
 */
function settingsExtensions(opts) {
  const tabSize = opts.tabSize || 2;
  return [
    EditorState.tabSize.of(tabSize),
    indentUnit.of(" ".repeat(tabSize)),
    opts.page
      ? pageMode(opts.page)
      : opts.visual
        ? visualMode({ ...opts.visual, cellExtensions })
        : [
            opts.lineNumbers !== false ? lineNumbers() : [],
            highlightActiveLine(),
            highlightActiveLineGutter(),
            bracketMatching(),
            indentOnInput(),
            typstWysiwygPlugin,
            syntaxHighlighting(typstHighlightStyle),
          ],
  ];
}

function buildExtensions(onChange, opts) {
  return [
    opts.extensions ?? [],
    settingsCompartment.of(settingsExtensions(opts)),
    history(),
    shared(opts),
    // On a touch screen the system's own selection has handles and a menu.
    opts.touch ? [] : [dropCursor(), rectangularSelection()],
    markedField,
    // The phone's search comes with its extensions.
    opts.touch ? [] : search({ top: true }),
    // What's found isn't left under the panel.
    EditorView.scrollMargins.of((view) => {
      const panel = searchPanelOpen(view.state) && view.dom.querySelector(".cm-search");
      return panel ? { top: panel.offsetHeight + 24 } : null;
    }),
    keymap.of([
      ...closeBracketsKeymap,
      ...searchKeymap,
      ...commandKeys,
      ...completionKeymap.filter(({ key }) => !opts.touch || key !== "Enter"),
      indentWithTab,
    ]),
    EditorView.lineWrapping,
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

/** Brings an editor up to date with the settings, as in `createEditorState`. */
export function applyOptions(view, opts) {
  view.dispatch({ effects: settingsCompartment.reconfigure(settingsExtensions(opts)) });
}

export function wrapSelection(view, prefix, suffix) {
  view.dispatch(
    view.state.changeByRange((range) => ({
      changes: [
        { from: range.from, insert: prefix },
        { from: range.to, insert: suffix },
      ],
      range: EditorSelection.range(range.from + prefix.length, range.to + prefix.length),
    })),
  );
  view.focus();
}

export function prefixLines(view, prefix) {
  const { state } = view;
  const changes = [];
  const seen = new Set();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let i = startLine; i <= endLine; i++) {
      if (seen.has(i)) continue;
      seen.add(i);
      const line = state.doc.line(i);
      changes.push({ from: line.from, insert: prefix });
    }
  }
  if (changes.length) view.dispatch({ changes });
  view.focus();
}

export function insertSnippet(view, snippet) {
  // `$|` marks the desired final cursor position. Optional.
  const cursorIdx = snippet.indexOf("$|");
  const text = cursorIdx === -1 ? snippet : snippet.replace("$|", "");
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + (cursorIdx === -1 ? text.length : cursorIdx)),
  });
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
