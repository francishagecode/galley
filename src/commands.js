// Everything Galley can be told to do by name: from a keyboard shortcut, or
// from the command palette. COMMANDS is the one list of them, which the
// palette, the shortcuts in the settings and the tooltips all read. What each
// one does is filled in by `bind` (see main.js).
//
// Shortcuts are looked up here before the editor sees the key, so what's
// listed is what happens, whatever CodeMirror's own keymap says.

import { eventKeys } from "./keys.js";

// Where a command makes sense:
//   anywhere   even over a dialog
//   app        whenever no dialog is open, the projects screen included
//   workspace  with a project showing
//   text       likewise, but the keyboard belongs to a text field or the list of
//              files when they have it
const COMMAND_ROWS = [
  ["app.commands", "Show All Commands", "General", "app", "Mod+Shift+P"],
  ["app.settings", "Settings", "General", "anywhere", "Mod+,"],
  ["app.shortcuts", "Keyboard Shortcuts", "General", "app"],
  ["app.projects", "Projects", "General", "workspace"],
  ["app.recent", "Open Recent Project…", "General", "app", "Mod+R"],
  ["app.theme", "Change Theme…", "General", "app"],

  ["file.newProject", "New Project…", "File", "app", "Mod+N"],
  ["file.open", "Open File…", "File", "app", "Mod+O"],
  ["file.openFolder", "Open Folder…", "File", "app", "Mod+Shift+O"],
  ["file.goTo", "Go to File…", "File", "workspace", "Mod+P"],
  ["file.recent", "Go to Recent File…", "File", "workspace", "Mod+Tab"],
  ["file.new", "New File…", "File", "workspace", "Mod+Alt+N"],
  ["file.rename", "Rename or Move File…", "File", "workspace"],
  ["file.duplicate", "Duplicate File", "File", "workspace"],
  ["file.history", "Earlier Versions of This File…", "File", "workspace"],
  ["file.save", "Save", "File", "workspace", "Mod+S"],
  ["file.saveAs", "Save As…", "File", "workspace", "Mod+Shift+S"],
  ["file.saveTemplate", "Save Project as Template…", "File", "workspace"],
  ["file.export", "Export…", "File", "workspace", "Mod+E"],
  ["file.exportAgain", "Export Again", "File", "workspace", "Mod+Alt+E"],
  ["file.print", "Print…", "File", "workspace"],
  ["file.closeTab", "Close Tab", "File", "tabs", "Mod+W"],
  ["file.reopenTab", "Reopen Closed Tab", "File", "tabs", "Mod+Shift+T"],
  ["file.nextTab", "Next Tab", "File", "tabs", "Mod+PageDown"],
  ["file.previousTab", "Previous Tab", "File", "tabs", "Mod+PageUp"],

  ["edit.undo", "Undo", "Edit", "workspace"],
  ["edit.redo", "Redo", "Edit", "workspace"],
  ["edit.find", "Find and Replace", "Edit", "workspace", "Mod+F"],
  ["edit.findInFiles", "Find in All Files", "Edit", "workspace", "Mod+Shift+F"],
  ["edit.definition", "Go to Definition", "Go", "workspace", "F12"],
  ["edit.uses", "Find Uses of Name or Label…", "Go", "workspace", "Shift+F12"],
  ["edit.parameters", "Show Parameters", "Edit", "text", "Mod+Shift+Space"],
  ["edit.goToHeading", "Go to Heading…", "Go", "workspace", "Mod+J"],
  ["edit.goToLine", "Go to Line…", "Go", "workspace", "Mod+Alt+G"],
  ["view.goToPage", "Go to Page…", "Go", "workspace", "Mod+Alt+P"],
  ["view.find", "Find in Preview…", "Go", "workspace", "Mod+Alt+Shift+F"],
  ["edit.problems", "Go to Problem…", "Go", "workspace", "Mod+Shift+M"],
  ["edit.todos", "Go to TODO…", "Go", "workspace"],
  ["edit.nextProblem", "Next Problem", "Go", "workspace", "F8"],
  ["edit.previousProblem", "Previous Problem", "Go", "workspace", "Shift+F8"],
  ["edit.back", "Go Back", "Go", "workspace", "Alt+ArrowLeft"],
  ["edit.forward", "Go Forward", "Go", "workspace", "Alt+ArrowRight"],
  ["edit.rename", "Rename Everywhere…", "Edit", "text", "F2"],
  ["edit.fix", "Fix Problem", "Edit", "workspace", "Mod+."],
  ["edit.format", "Format Document", "Edit", "workspace", "Alt+Shift+F"],
  ["edit.spelling", "Check Spelling…", "Edit", "workspace", "F7"],
  ["edit.comment", "Toggle Comment", "Edit", "text", "Mod+/"],
  ["edit.nextMatch", "Select Next Occurrence", "Edit", "text", "Mod+D"],
  ["edit.allMatches", "Select All Occurrences", "Edit", "text", "Mod+Shift+L"],
  ["edit.cursorUp", "Add Cursor Above", "Edit", "text", "Mod+Alt+ArrowUp"],
  ["edit.cursorDown", "Add Cursor Below", "Edit", "text", "Mod+Alt+ArrowDown"],
  ["edit.grow", "Grow Selection", "Edit", "text", "Alt+Shift+ArrowRight"],
  ["edit.shrink", "Shrink Selection", "Edit", "text", "Alt+Shift+ArrowLeft"],
  ["edit.lineUp", "Move Line Up", "Edit", "text", "Alt+ArrowUp"],
  ["edit.lineDown", "Move Line Down", "Edit", "text", "Alt+ArrowDown"],
  ["edit.copyLine", "Duplicate Line", "Edit", "text", "Alt+Shift+ArrowDown"],
  ["edit.deleteLine", "Delete Line", "Edit", "text", "Mod+Shift+K"],
  ["edit.joinLines", "Join Lines", "Edit", "text"],
  ["edit.sortLines", "Sort Lines", "Edit", "text"],
  ["edit.upper", "Upper Case", "Edit", "text"],
  ["edit.lower", "Lower Case", "Edit", "text"],
  ["edit.title", "Capitalize Words", "Edit", "text"],
  ["edit.convert", "Convert Markdown or LaTeX to Typst", "Edit", "text"],
  ["edit.fold", "Fold Section", "Edit", "text", "Mod+{"],
  ["edit.unfold", "Unfold Section", "Edit", "text", "Mod+}"],
  ["edit.foldAll", "Fold All Sections", "Edit", "workspace"],
  ["edit.unfoldAll", "Unfold All Sections", "Edit", "workspace"],

  ["edit.sectionUp", "Move Section Up", "Edit", "text"],
  ["edit.sectionDown", "Move Section Down", "Edit", "text"],
  ["edit.sectionOut", "Move Section to a File of Its Own…", "Edit", "text"],
  ["edit.promote", "Raise Section a Level", "Edit", "text"],
  ["edit.demote", "Lower Section a Level", "Edit", "text"],

  ["format.bold", "Bold", "Format", "text", "Mod+B"],
  ["format.italic", "Italic", "Format", "text", "Mod+I"],
  ["format.underline", "Underline", "Format", "text", "Mod+U"],
  ["format.strike", "Strikethrough", "Format", "text", "Mod+Shift+X"],
  ["format.highlight", "Highlight", "Format", "text", "Mod+Shift+H"],
  ["format.super", "Superscript", "Format", "text"],
  ["format.sub", "Subscript", "Format", "text"],
  ["format.smallcaps", "Small Caps", "Format", "text"],
  ["format.text", "Plain Text, No Heading", "Format", "text", "Mod+Alt+0"],
  ["format.h1", "Heading 1", "Format", "text", "Mod+Alt+1"],
  ["format.h2", "Heading 2", "Format", "text", "Mod+Alt+2"],
  ["format.h3", "Heading 3", "Format", "text", "Mod+Alt+3"],
  ["format.list", "Bullet List", "Format", "text", "Mod+Shift+8"],
  ["format.numbered", "Numbered List", "Format", "text", "Mod+Shift+7"],
  ["format.quote", "Quote", "Format", "text", "Mod+Shift+9"],
  ["format.code", "Inline Code", "Format", "text"],
  ["format.codeBlock", "Code Block", "Format", "text"],
  ["format.math", "Inline Math", "Format", "text", "Mod+Alt+M"],
  ["format.mathBlock", "Display Math", "Format", "text"],
  ["format.link", "Link", "Format", "text", "Mod+K"],
  ["format.image", "Image", "Format", "text"],
  ["format.table", "Table…", "Format", "text"],
  ["format.rule", "Horizontal Rule", "Format", "text"],
  ["format.footnote", "Footnote", "Format", "text"],
  ["format.pageBreak", "Page Break", "Format", "text"],
  ["format.outline", "Table of Contents", "Format", "text"],
  ["format.comment", "Comment", "Format", "text"],

  ["table.rowAbove", "Insert Row Above", "Table", "text"],
  ["table.rowBelow", "Insert Row Below", "Table", "text"],
  ["table.columnLeft", "Insert Column to the Left", "Table", "text"],
  ["table.columnRight", "Insert Column to the Right", "Table", "text"],
  ["table.moveUp", "Move Row Up", "Table", "text"],
  ["table.moveDown", "Move Row Down", "Table", "text"],
  ["table.moveLeft", "Move Column Left", "Table", "text"],
  ["table.moveRight", "Move Column Right", "Table", "text"],
  ["table.deleteRow", "Delete Row", "Table", "text"],
  ["table.deleteColumn", "Delete Column", "Table", "text"],

  ["insert.reference", "Insert Reference…", "Insert", "workspace", "Mod+Alt+R"],
  ["insert.source", "Add Source by DOI…", "Insert", "workspace"],
  ["insert.symbol", "Insert Symbol…", "Insert", "workspace", "Mod+Alt+S"],
  ["insert.package", "Insert Package…", "Insert", "workspace"],
  ["insert.snippet", "Insert Snippet…", "Insert", "workspace"],
  ["insert.updatePackages", "Update Packages…", "Insert", "workspace"],

  ["view.words", "Words by Section…", "View", "workspace"],
  ["view.sidebar", "Toggle Sidebar", "View", "workspace", "Mod+\\"],
  ["view.outline", "Show Outline", "View", "workspace"],
  ["view.pages", "Show Pages", "View", "workspace"],
  ["view.images", "Show Images", "View", "workspace"],
  ["view.git", "Show Git", "View", "workspace", "Mod+Shift+G"],
  ["view.nextMode", "Visual, Page or Source", "View", "workspace", "Mod+Shift+E"],
  ["view.asVisual", "Edit the Text the Way It Reads", "View", "workspace"],
  ["view.asPage", "Edit on the Pages", "View", "workspace"],
  ["view.asSource", "Edit the Typst Source", "View", "workspace"],
  ["view.editor", "Editor Only", "View", "workspace"],
  ["view.both", "Editor and Preview", "View", "workspace"],
  ["view.preview", "Preview Only", "View", "workspace"],
  ["view.below", "Preview Below or Beside the Text", "View", "workspace"],
  ["view.focus", "Focus Mode", "View", "workspace", "Mod+Alt+F"],
  ["view.window", "Preview in Its Own Window", "View", "workspace"],
  ["view.zoomIn", "Zoom Preview In", "View", "workspace", "Mod+=", "Mod++"],
  ["view.zoomOut", "Zoom Preview Out", "View", "workspace", "Mod+-"],
  ["view.zoomReset", "Preview at Actual Size", "View", "workspace", "Mod+0"],
  ["view.zoomFit", "Fit Preview to Width", "View", "workspace"],
  ["view.zoomPage", "Fit Whole Page in Preview", "View", "workspace"],
  ["view.present", "Present", "View", "workspace", "F5"],
  ["view.single", "Single Pages", "View", "workspace"],
  ["view.spread", "Spreads, Page 1 on Its Own", "View", "workspace"],
  ["view.pairs", "Spreads from Page 1", "View", "workspace"],
];

export const COMMANDS = COMMAND_ROWS.map(([id, title, group, where, ...keys]) => ({
  id,
  title,
  group,
  where,
  keys,
}));

// On a Mac, Option with an arrow moves the cursor by a word, and with other keys
// it types characters.
const MAC_KEYS = {
  "edit.back": ["Ctrl+-"],
  "edit.forward": ["Ctrl+_"],
  "edit.format": ["Ctrl+Shift+F"],
  "edit.grow": ["Ctrl+Shift+ArrowRight"],
  "edit.shrink": ["Ctrl+Shift+ArrowLeft"],
  "file.recent": ["Ctrl+Tab"], // ⌘⇥ is for changing apps
};

const same = (a, b) => a.length === b.length && a.every((keys, i) => keys === b[i]);

/**
 * Runs commands and keeps their shortcuts. `overrides` (`{ id: [keys] }`)
 * holds the shortcuts that were changed, and is edited in place; `changed` is
 * called after. `available(where)` says whether commands of that kind can run
 * now, `typing()` whether something other than the editor has the keyboard, and
 * `taken(event)` whether a key is for something that goes before the shortcuts.
 * `more` are commands besides the ones here (`{ id, title, group, where, keys }`).
 */
export function createCommands({
  more = [],
  overrides,
  changed,
  available,
  typing,
  taken = () => false,
  mac = false,
}) {
  const list = [...COMMANDS, ...more];
  const byId = new Map(list.map((command) => [command.id, command]));
  const actions = new Map();
  let byKeys = null;
  let recorder = null;

  const defaultKeys = (id) => (mac && MAC_KEYS[id]) || (byId.get(id)?.keys ?? []);

  /** The shortcuts of a command. What the user chose for another isn't its own any more. */
  function keysFor(id) {
    if (overrides[id]) return overrides[id];
    // Without those of commands there aren't, which another version may have.
    const known = Object.keys(overrides).filter((it) => byId.has(it));
    const chosen = known.flatMap((it) => overrides[it]);
    return defaultKeys(id).filter((keys) => !chosen.includes(keys));
  }

  /** The command for `keys`. */
  function find(keys) {
    if (!byKeys) {
      byKeys = new Map();
      for (const { id } of list) {
        for (const k of keysFor(id)) if (!byKeys.has(k)) byKeys.set(k, id);
      }
    }
    return byKeys.get(keys);
  }

  function canRun(id) {
    const action = actions.get(id);
    return Boolean(action && available(byId.get(id).where) && (action.enabled?.() ?? true));
  }

  function run(id) {
    if (canRun(id)) actions.get(id).run();
  }

  function setKeys(id, keys) {
    if (same(keys, defaultKeys(id))) delete overrides[id];
    else overrides[id] = keys;
    byKeys = null;
    changed();
  }

  return {
    /** Fills in what commands do: `{ id: run }`, or `{ id: { run, enabled } }`. */
    bind(table) {
      for (const [id, action] of Object.entries(table)) {
        if (!byId.has(id)) throw new Error(`unknown command: ${id}`);
        actions.set(id, typeof action === "function" ? { run: action } : action);
      }
    },
    run,
    canRun,
    keysFor,
    find,
    setKeys,
    defaultKeys,
    isChanged: (id) => id in overrides,
    reset: (id) => setKeys(id, defaultKeys(id)),
    /** Takes `next` (like `overrides`) for all the changed shortcuts. */
    replaceKeys(next) {
      for (const id of Object.keys(overrides)) delete overrides[id];
      Object.assign(overrides, next);
      byKeys = null;
      changed();
    },
    /** Hands every shortcut pressed to `callback` instead of running it; null to stop. */
    record: (callback) => (recorder = callback),
    /** The commands that do something. */
    all: () => list.filter(({ id }) => actions.has(id)),
    /** Runs the command a keydown event is the shortcut of, if there's one. */
    onKeyDown(e) {
      if (e.defaultPrevented || e.isComposing) return;
      const all = eventKeys(e, { mac });
      const keys = all.find((it) => actions.has(find(it)));
      if (recorder) {
        e.preventDefault();
        e.stopPropagation();
        if (all.length) recorder(keys ?? all.at(-1));
        return;
      }
      if (!keys || taken(e)) return;
      const id = find(keys);
      const { where } = byId.get(id);
      if (!available(where) || (where === "text" && typing())) return;
      // Ours even when there's nothing to do just now, so it never falls
      // through to what the browser or CodeMirror would do instead.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat || REPEATS.has(id)) run(id);
    },
  };
}

// Commands that go on while their key is held down.
const REPEATS = new Set([
  ...["edit.grow", "edit.shrink", "edit.cursorUp", "edit.cursorDown"],
  ...["edit.lineUp", "edit.lineDown", "edit.copyLine", "edit.deleteLine", "edit.nextMatch"],
  ...["view.zoomIn", "view.zoomOut"],
]);
