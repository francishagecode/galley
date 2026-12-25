// The phone's interface, around the editor and preview it shares with the desktop:
// writing first, everything else a thumb's reach away. `createPhone` puts it in
// place before the first project opens; see `workspace` in main.js. It returns what
// starts the app.
import "./mobile.css";
import { closeSearchPanel, searchPanelOpen, openSearchPanel } from "@codemirror/search";
import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { h } from "../dom.js";
import { projects } from "../platform.js";
import { LIGHT_THEMES } from "../settings.js";
import { menus } from "../ui.js";
import { createBar, run } from "./bar.js";
import { contextAt, contextField } from "./context.js";
import { followEdges } from "./edges.js";
import * as edits from "./edits.js";
import { phoneSearch } from "./find.js";
import { applyFocus, focusExtension, isFocused, setFocus } from "./focus.js";
import { hints } from "./hints.js";
import { icon } from "./icons.js";
import { createInsert } from "./insert.js";
import { createListen } from "./listen.js";
import { createNotes } from "./notes.js";
import { pasteExtension } from "./paste.js";
import { createProjects } from "./projects.js";
import { createReader } from "./reader.js";
import { createRefs } from "./refs.js";
import { createShare } from "./share.js";
import { actionSheet, askSheet, openSheet, promptSheet, toast } from "./sheet.js";
import { createStats } from "./stats.js";
import { openSymbols } from "./symbols.js";
import { openTable } from "./table.js";
import { createUndo } from "./undo.js";

export function createPhone(workspace) {
  const { hooks, view, settings, project, home } = workspace;
  const { phone } = window.galley;
  const { body } = document;
  const appEl = document.getElementById("app");
  const mainEl = document.querySelector(".main");

  // Fields that grow with their text do so by themselves (`field-sizing`) from
  // WebView 123 on.
  if (!CSS.supports("field-sizing", "content")) {
    body.addEventListener("input", ({ target }) => {
      if (!(target instanceof HTMLTextAreaElement)) return;
      target.style.height = "auto";
      target.style.height = `${target.scrollHeight + target.offsetHeight - target.clientHeight}px`;
    });
  }

  followEdges((colors) => phone.colors(colors));

  const haptic = (kind = "key") => settings.haptics && phone.haptic(kind);

  // Questions and names are asked for in sheets.
  window.galley.ask = async ({ buttons, confirm = "OK", cancel = "Cancel", ...question }) => {
    if (buttons) return askSheet({ ...question, buttons });
    return (await askSheet({ ...question, buttons: [confirm, cancel] })) === 0;
  };
  window.galley.save = async ({ defaultPath, filters = [] }) => {
    const slash = defaultPath.lastIndexOf("/");
    const dir = slash < 0 ? project.root : defaultPath.slice(0, slash);
    const ext = filters[0]?.extensions[0];
    const name = await promptSheet({
      title: "Name",
      value: defaultPath.slice(slash + 1),
      select: "stem",
      confirm: "Save",
      check: (text) => (/[\\:*?"<>|]/.test(text) ? "A name can't have \\ : * ? \" < > or |" : null),
    });
    if (!name) return null;
    return `${dir}/${!ext || name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`}`;
  };

  // So are menus, those of the parts shared with the desktop too.
  menus.show = (items) =>
    actionSheet({
      items: items
        .filter((item) => !/File Manager|Path$/.test(item.label ?? ""))
        .map((item) =>
          item === "-" ? item : { ...item, danger: /Trash|Discard|Delete|Remove/.test(item.label) },
        ),
    });

  /* =================================================================
     Pieces
     ----------------------------------------------------------------- */

  const refs = createRefs(workspace);
  const symbols = () => openSymbols(view, { haptic });
  const insert = createInsert({ workspace, refs, haptic, symbols });
  const reader = createReader({ workspace, haptic });
  const projectTitle = () => screen.title();
  const share = createShare({ workspace, projectTitle });
  const stats = createStats({ workspace, onChange: () => (showTitle(), screen.reflect()) });
  const notes = createNotes({ workspace, insert, projectTitle });
  const undos = createUndo();
  const screen = createProjects({ workspace, notes, stats, undos });
  const bar = createBar({
    view,
    haptic,
    actions: {
      insert: insert.open,
      link: insert.addLink,
      table: () => openTable(view, { haptic }),
      symbols,
      block: blockSheet,
      togglePreview: () => setMode(workspace.viewMode === "both" ? "editor" : "both"),
      peek(on) {
        body.classList.toggle("peeking", on);
        layoutChanged();
      },
    },
  });

  /* =================================================================
     The bars at the top and bottom
     ----------------------------------------------------------------- */

  const button = (name, label, action, props = {}) =>
    h(
      "button",
      { type: "button", class: "icon-btn", "aria-label": label, on: { click: action }, ...props },
      icon(name),
    );

  const titleName = h("b", {});
  const titleInfo = h("small", {});
  const title = h(
    "button",
    { type: "button", class: "phone-title", on: { click: () => openPanel("outline") } },
    titleName,
    titleInfo,
  );
  // While writing, the bar over the keyboard has these.
  const undoButton = button("undo", "Undo", () => undo(view), { class: "icon-btn top-undo" });
  const redoButton = button("redo", "Redo", () => redo(view), { class: "icon-btn top-undo" });
  const gitChip = document.getElementById("git-chip");
  const top = h(
    "header",
    { class: "phone-top" },
    button("home", "Projects", () => workspace.goHome()),
    title,
    gitChip,
    undoButton,
    redoButton,
    reader.button,
    button("more", "More", () => moreSheet()),
  );
  // The text keeps the cursor when one is tapped, to write on after a sheet.
  top.addEventListener("mousedown", (e) => e.preventDefault());

  const MODES = { editor: ["pen", "Write"], both: ["split", "Both"], preview: ["eye", "Read"] };
  const modes = h("div", { class: "phone-modes", role: "tablist", "aria-label": "View" });
  for (const [mode, [name, label]] of Object.entries(MODES)) {
    modes.append(
      h(
        "button",
        { type: "button", role: "tab", "data-mode": mode, on: { click: () => (haptic(), setMode(mode)) } }, // prettier-ignore
        icon(name),
        h("span", {}, label),
      ),
    );
  }
  const bottom = h(
    "nav",
    { class: "phone-bottom", "aria-label": "Document" },
    button("menu", "Outline, files and Git", () => openPanel(settings.sidebarTab)),
    modes,
    button("share", "Share", () => share.open()),
  );
  const errorChip = h("button", { type: "button", class: "error-chip", hidden: true });
  const listen = createListen({ workspace, haptic, onChange: () => layoutChanged() });
  mainEl.prepend(top);
  mainEl.append(errorChip, bar.el, listen.el, bottom);

  function showTitle() {
    const path = workspace.activePath;
    if (!project.kind) return;
    const name = path
      ? path
          .split("/")
          .pop()
          .replace(/\.typ$/i, "")
      : "Untitled";
    const folder = project.kind === "folder" ? projectTitle() : "";
    const isMain = path && path === project.entry;
    titleName.textContent = (isMain && folder) || name;
    const words = `${stats.words.toLocaleString()} word${stats.words === 1 ? "" : "s"}`;
    titleInfo.textContent = isMain || !folder ? words : `${folder} · ${words}`;
  }

  function reflectHistory() {
    undoButton.disabled = undoDepth(view.state) === 0;
    redoButton.disabled = redoDepth(view.state) === 0;
    redoButton.hidden = redoButton.disabled;
  }

  /* =================================================================
     Writing, both, or reading
     ----------------------------------------------------------------- */

  function setMode(mode) {
    if (mode === "preview") view.contentDOM.blur();
    workspace.setViewMode(mode);
  }

  hooks.modeChanged = (mode) => {
    for (const b of modes.children) {
      const on = b.dataset.mode === mode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    }
    bar.eyeKey.classList.toggle("is-active", mode === "both");
    body.dataset.mode = mode;
    reader.hideChip();
    reader.flow.setAside(false);
    layoutChanged();
  };

  const previewShows = () =>
    body.dataset.mode !== "editor" ||
    body.classList.contains("lens") ||
    body.classList.contains("peeking");

  hooks.previewShows = previewShows;
  hooks.reveal = (place) => reader.reveal(place);
  hooks.fit = () => reader.flow.request();
  hooks.pagesComing = (result) => reader.flow.coming(result);
  hooks.pagesChanged = () => reader.flow.came();
  hooks.asPrinted = () => reader.flow.setAside(true);
  // A word that isn't whole yet isn't on the page, nor is what's written after a
  // mistake. The strip shows the last thing before it that is.
  hooks.near = (head) => {
    if (!body.classList.contains("lens")) return [];
    const from = Math.max(0, head - 300);
    const words = view.state.sliceDoc(from, head).matchAll(/[\p{L}\p{N}]+/gu);
    const ends = Array.from(words, (word) => from + word.index + word[0].length);
    return ends.reverse().filter((end) => end < head).slice(0, 12); // prettier-ignore
  };

  /** The preview came or went, or has another size. */
  function layoutChanged() {
    if (!project.kind) return;
    if (previewShows()) workspace.compileNow();
    reader.setLens(body.classList.contains("lens") && !body.classList.contains("peeking") && body.dataset.mode === "editor"); // prettier-ignore
    requestAnimationFrame(() => {
      reader.apply();
      if (previewShows()) workspace.syncPreviewToCursor();
      if (body.classList.contains("writing")) showCursor();
    });
  }

  const showCursor = () =>
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main) });

  // The preview keeps up while it's there to see. Otherwise compiling is only for
  // the errors and the page count, which can wait for a pause.
  hooks.compileDelay = () => {
    if (home.visible) return 3000;
    if (!previewShows()) return saver ? 5000 : 1300;
    return saver ? 400 : 16;
  };
  let saver = false; // the battery's

  // Both, with the keyboard up, leaves a strip of the page over the text. Its size is
  // the user's: the line between them can be dragged.
  const divider = document.getElementById("resizer");
  divider.addEventListener("pointerdown", (e) => {
    const split = document.getElementById("split");
    const box = split.getBoundingClientRect();
    if (box.width > box.height * 1.2) return; // side by side, which main.js does
    e.stopImmediatePropagation();
    divider.setPointerCapture(e.pointerId);
    divider.classList.add("dragging");
    const name = body.classList.contains("keyboard-open") ? "--strip-h" : "--preview-h";
    const move = (event) => {
      const share = (event.clientY - box.top) / box.height;
      split.style.setProperty(name, `${Math.max(12, Math.min(80, share * 100)).toFixed(1)}%`);
    };
    divider.addEventListener("pointermove", move);
    const end = () => {
      divider.classList.remove("dragging");
      divider.removeEventListener("pointermove", move);
    };
    divider.addEventListener("pointerup", end, { once: true });
    divider.addEventListener("pointercancel", end, { once: true });
  }, true); // prettier-ignore

  /* ----- The equation being written, as it will look ----- */

  let lensTimer = null;
  function updateLens() {
    const writing = body.classList.contains("writing");
    const room = document.getElementById("split").clientHeight > 250;
    const math = writing && room && settings.liveMath && contextAt(view.state).mode === "math";
    const on = body.classList.contains("lens");
    clearTimeout(lensTimer);
    if (math === on) return;
    // It comes at once and goes a little later, so passing through doesn't flicker.
    lensTimer = setTimeout(
      () => {
        body.classList.toggle("lens", math);
        layoutChanged();
      },
      math ? 120 : 900,
    );
  }

  // Turned on its side there may be no room for it.
  window.addEventListener("resize", updateLens);

  /* =================================================================
     The keyboard
     ----------------------------------------------------------------- */

  let keyboardOpen = false;
  function reflectWriting() {
    const writing = keyboardOpen && view.hasFocus;
    body.classList.toggle("keyboard-open", keyboardOpen);
    if (body.classList.contains("writing") === writing) return;
    body.classList.toggle("writing", writing);
    if (writing) {
      bar.update();
    }
    updateLens();
    layoutChanged();
  }
  phone.listen("keyboard", ({ open }) => {
    keyboardOpen = open;
    // A keyboard put away means done: nothing keeps blinking.
    if (!open && view.hasFocus && !phone.isComing()) view.contentDOM.blur();
    reflectWriting();
  });

  hooks.editorExtensions = [
    contextField,
    phoneSearch(),
    focusExtension(),
    pasteExtension(),
    hints(),
    Prec.high(
      keymap.of([
        { key: "Enter", run: () => settings.smartLists && run(view, edits.continueList) },
        { key: "Alt-ArrowUp", run: () => run(view, edits.moveBlock, -1) },
        { key: "Alt-ArrowDown", run: () => run(view, edits.moveBlock, 1) },
      ]),
    ),
    // Dollar signs come in pairs too: one alone is an error until there's another.
    EditorState.languageData.of((state, pos) => {
      const escaped = state.sliceDoc(Math.max(0, pos - 1), pos) === "\\";
      const brackets = ["(", "[", "{", '"', ...(escaped ? [] : ["$"])];
      return [{ closeBrackets: { brackets, before: ")]}:;>$" } }];
    }),
    EditorView.contentAttributes.of(() => ({
      spellcheck: String(settings.autocorrect),
      autocorrect: settings.autocorrect ? "on" : "off",
      autocapitalize: settings.autocorrect ? "sentences" : "off",
      "aria-label": "Text",
    })),
    EditorView.scrollMargins.of(() => ({ top: 24, bottom: 36 })),
    EditorView.domEventHandlers({
      focus: () => void requestAnimationFrame(reflectWriting),
      blur: () => void requestAnimationFrame(reflectWriting),
    }),
    EditorView.updateListener.of((update) => {
      if (body.classList.contains("writing")) bar.update();
      if (update.docChanged) reflectHistory();
      if (update.docChanged || update.selectionSet) updateLens();
    }),
  ];
  hooks.completions = [refs.complete];

  /* =================================================================
     Outline, files, images and Git, as a sheet
     ----------------------------------------------------------------- */

  const sidebar = document.getElementById("sidebar");
  let panel = null;

  // The files are a tab like the others here, not a list of their own above them.
  const files = document.getElementById("file-tree").closest("section");
  files.classList.add("sidebar-panel");
  files.id = "files-panel";
  files.hidden = settings.sidebarTab !== "files";
  files.querySelector(".sidebar-header").remove();
  document.getElementById("outline-panel").after(files);
  document.getElementById("tab-outline").after(
    h("button", { id: "tab-files", class: "sidebar-tab", role: "tab", "data-tab": "files", "aria-controls": "files-panel" }, "Files"), // prettier-ignore
  );
  files.append(
    h(
      "button",
      { type: "button", class: "ghost-btn panel-action", on: { click: () => newFile() } },
      icon("plus"),
      "New file",
    ),
  );

  async function newFile() {
    panel?.close();
    await workspace.newProjectFile();
  }

  function openPanel(tab) {
    if (!project.kind) return;
    workspace.setSidebarTab(tab);
    if (panel) return;
    markPlace();
    panel = openSheet({ label: "Document", className: "is-nav is-tall", body: [sidebar] });
    panel.closed.then(() => {
      panel = null;
      setTimeout(() => !panel && appEl.prepend(sidebar), 180);
    });
  }
  hooks.showPanel = openPanel;
  hooks.leavePanel = () => panel?.close();

  /** Marks the heading the cursor is under in the outline. */
  function markPlace() {
    const { head } = view.state.selection.main;
    const items = [...document.querySelectorAll("#sidebar-list .outline-item")];
    const here = items.findLast((item) => +item.dataset.offset <= head);
    for (const item of items) item.classList.toggle("is-here", item === here);
    requestAnimationFrame(() => here?.scrollIntoView({ block: "center" }));
  }

  document.getElementById("sidebar-list").addEventListener("contextmenu", (e) => {
    const item = e.target.closest(".outline-item");
    if (!item) return;
    e.preventDefault();
    const from = +item.dataset.offset;
    const section = edits.sectionAt(view.state.doc, from);
    if (!section) return;
    const act = (edit, ...args) => {
      const spec = edit(view.state, from, ...args);
      if (spec) view.dispatch(spec);
      else toast("It can't go any further.");
    };
    actionSheet({
      title: section.text,
      items: [
        { icon: "arrowUp", label: "Move up", action: () => act(edits.moveSection, -1) },
        { icon: "arrowDown", label: "Move down", action: () => act(edits.moveSection, 1) },
        "-",
        { icon: "outdent", label: "A level higher", action: () => act(edits.shiftSection, -1) },
        { icon: "indent", label: "A level lower", action: () => act(edits.shiftSection, 1) },
        "-",
        {
          icon: "select",
          label: "Select it",
          action() {
            panel?.close();
            view.dispatch({ selection: { anchor: section.from, head: section.to } });
            view.focus();
          },
        },
        {
          icon: "trash",
          label: "Delete it",
          detail: "With everything under it",
          danger: true,
          action() {
            view.dispatch({ changes: { from: section.from, to: section.to }, userEvent: "delete" });
            toast(`Deleted ${section.text}`, { label: "Undo", run: () => undo(view) });
          },
        },
      ],
    });
  });

  // Rows have a button for what a long press on them does as well.
  document.addEventListener("click", (e) => {
    const more = e.target.closest?.(".row-more");
    if (!more) return;
    e.preventDefault();
    e.stopPropagation();
    const { left, top: y } = more.getBoundingClientRect();
    more.parentElement.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: left, clientY: y }),
    );
  }, true); // prettier-ignore
  document.addEventListener("contextmenu", () => haptic("hold"));

  /* ----- Images ----- */

  function imageMenu(e) {
    const tile = e.target.closest(".asset");
    if (!tile) return;
    e.preventDefault();
    e.stopPropagation();
    const asset = workspace.resources.asset(tile.dataset.path);
    if (!asset) return;
    actionSheet({
      title: asset.name,
      items: [
        {
          icon: "plus",
          label: "Insert it",
          detail: "Where the cursor is",
          action() {
            panel?.close();
            insert.placePictures([asset.path]);
          },
        },
        {
          icon: "search",
          label: "Show where it's used",
          disabled: !tile.classList.contains("is-used"),
          action() {
            panel?.close();
            if (workspace.viewMode === "editor") setMode("both");
            workspace.showImageUses(asset);
          },
        },
        { icon: "share", label: "Share", action: () => shareFile(asset.path) },
        "-",
        {
          icon: "trash",
          label: "Move to the trash",
          danger: true,
          action: () => workspace.trashImage(asset),
        },
      ],
    });
  }
  const images = document.getElementById("resources-panel");
  images.addEventListener("click", imageMenu, true);
  images.addEventListener("contextmenu", imageMenu, true);

  /* ----- Files ----- */

  const nameOf = (path) => path.split("/").pop();
  const failed = (e) => toast(String(e.message ?? e));

  hooks.fileRow = (row) =>
    row.append(
      h("button", { type: "button", class: "row-more", "aria-label": "More" }, icon("more")),
    );
  hooks.fileMenu = (path) => {
    const isEntry = path === project.entry;
    actionSheet({
      title: nameOf(path),
      items: [
        { icon: "pen", label: "Open", action: () => openFile(path) },
        project.kind === "folder" && {
          icon: "files",
          label: isEntry ? "This is the main file" : "Make it the main file",
          detail: "The one the pages are made from",
          disabled: isEntry,
          action: () => workspace.setEntry(path),
        },
        workspace.git.hasVersions && {
          icon: "history",
          label: "Its versions",
          action: () => workspace.git.fileVersions(path),
        },
        "-",
        { icon: "rename", label: "Rename or move", action: () => renameFile(path) },
        { icon: "duplicate", label: "Duplicate", action: () => duplicateFile(path) },
        { icon: "share", label: "Share", action: () => shareFile(path) },
        {
          icon: "trash",
          label: "Move to the trash",
          danger: true,
          disabled: isEntry,
          action: () => trashFile(path),
        },
      ],
    });
  };

  async function openFile(path) {
    panel?.close();
    await workspace.loadFileIntoView(path);
  }

  async function renameFile(path) {
    const rel = path.slice(project.root.length + 1);
    const name = await promptSheet({
      title: "Rename or move",
      value: rel,
      select: "stem",
      hint: "With a folder, like chapters/one.typ, it moves there.",
      check: (text) =>
        text.split("/").some((part) => !part.trim() || part.startsWith(".")) ? "That isn't a name for a file." : null, // prettier-ignore
    });
    if (!name || name === rel) return;
    const to = `${project.root}/${/\.\w+$/.test(name) ? name : `${name}.typ`}`;
    try {
      await workspace.moveFile(path, to, phone.moveFile);
      toast("What includes it has to be told its new name.");
    } catch (e) {
      failed(e);
    }
  }

  async function duplicateFile(path) {
    try {
      await workspace.saveAll();
      const dir = path.slice(0, path.lastIndexOf("/"));
      const to = `${dir}/${await phone.freeName(dir, nameOf(path))}`;
      await phone.writeFile(to, await phone.readFile(path));
      await workspace.refreshProjectFiles();
      await openFile(to);
    } catch (e) {
      failed(e);
    }
  }

  async function shareFile(path) {
    try {
      await workspace.saveAll();
      await phone.share([path], nameOf(path));
    } catch (e) {
      failed(e);
    }
  }

  async function trashFile(path) {
    try {
      const id = await workspace.trashFile(path);
      toast(`${nameOf(path)} is in the trash`, {
        label: "Undo",
        run: async () => {
          await phone.trash.restore(id);
          await workspace.refreshProjectFiles();
        },
      });
    } catch (e) {
      failed(e);
    }
  }

  /* =================================================================
     Sheets for the block, and for the rest
     ----------------------------------------------------------------- */

  function blockSheet() {
    const step = (name, label, edit, ...args) =>
      h(
        "button",
        {
          type: "button",
          class: "tile",
          on: {
            click() {
              haptic();
              if (!run(view, edit, ...args)) toast("It can't go any further.");
            },
          },
        },
        icon(name),
        h("span", {}, label),
      );
    const once = (name, label, edit, ...args) => {
      const tile = step(name, label, edit, ...args);
      tile.addEventListener("click", () => sheet.close());
      return tile;
    };
    const sheet = openSheet({
      title: "This block",
      className: "is-low",
      body: [
        h(
          "div",
          { class: "tiles" },
          step("arrowUp", "Up", edits.moveBlock, -1),
          step("arrowDown", "Down", edits.moveBlock, 1),
          once("duplicate", "Duplicate", edits.duplicateBlock),
          once("trash", "Delete", edits.deleteBlock),
          once("heading", "Heading", edits.setHeading, 2),
          once("list", "Bullets", edits.toggleList, "-"),
          once("numbers", "Numbers", edits.toggleList, "+"),
          once("type", "Plain", edits.setHeading, 0),
        ),
      ],
    });
  }

  function moreSheet() {
    const { git } = workspace;
    actionSheet({
      items: [
        { icon: "search", label: "Find and replace", action: find },
        { icon: "focus", label: "Focus", detail: "Just the paragraph you're on", action: () => focusMode(true) }, // prettier-ignore
        { icon: "listen", label: "Listen", detail: "Read aloud, from where you are", action: readAloud }, // prettier-ignore
        { icon: "flame", label: "Words", detail: `${stats.words.toLocaleString()} here, ${stats.today.toLocaleString()} today`, action: () => stats.show() }, // prettier-ignore
        "-",
        git.ready && {
          icon: "sync",
          label: git.shared ? "Save and sync" : "Save this version",
          detail: git.shared
            ? "Everything you changed, sent to the server"
            : "To look back at, or go back to",
          action: () => git.saveAndSync(),
        },
        git.hasVersions && {
          icon: "history",
          label: "Earlier versions",
          action: () => git.versions(),
        },
        project.kind === "folder" && { icon: "branch", label: git.ready ? "Changes and branches" : "Keep versions with Git", action: () => openPanel("git") }, // prettier-ignore
        project.kind === "folder" && { icon: "files", label: "Files", action: () => openPanel("files") }, // prettier-ignore
        project.kind === "folder" && { icon: "image", label: "Images", action: () => openPanel("images") }, // prettier-ignore
        "-",
        { icon: "settings", label: "Settings", action: () => workspace.openSettings() },
      ],
    });
  }

  function find() {
    if (workspace.viewMode === "preview") setMode("editor");
    openSearchPanel(view);
  }

  function focusMode(on) {
    if (on && workspace.viewMode !== "editor") setMode("editor");
    setFocus(view, on);
    if (!on) return;
    view.focus();
    phone.keyboard(true);
  }
  /** From the cursor, or what's on screen while reading. */
  async function readAloud() {
    if (isFocused()) focusMode(false);
    if (workspace.viewMode === "preview") {
      const place = await reader.flow.firstText();
      setMode("editor");
      if (place?.path) await workspace.showSource({ path: place.path, from: place.offset }, { focus: false }); // prettier-ignore
    }
    listen.start();
  }
  const leaveFocus = button("close", "Leave focus", () => focusMode(false));
  leaveFocus.classList.add("leave-focus");
  mainEl.append(leaveFocus);

  /* =================================================================
     Following the editor
     ----------------------------------------------------------------- */

  hooks.flash = (message) => toast(message);
  hooks.openUrl = (url) => phone.openUrl(url);
  hooks.previewTapped = (e, jump) => reader.tapped(e, jump);
  hooks.projectMenu = (record) => screen.projectMenu(record);
  hooks.edited = (update, { reload }) => {
    const typed = !reload && update.transactions.some((tr) => tr.isUserEvent("input") || tr.isUserEvent("delete")); // prettier-ignore
    const pasted = update.transactions.some((tr) => tr.isUserEvent("input.paste"));
    stats.edited({ typed: typed && !pasted });
    listen.edited(update);
  };

  hooks.undoOf = undos.of;
  hooks.closing = () => undos.keep(workspace.openStates());
  hooks.cursorMoved = (update) => listen.cursorMoved(update);

  // Half a line is often an error, so while someone's typing it can wait.
  let firstError = null;
  let errorTimer = null;
  // A package that couldn't be had without a network: once there's one, it can.
  let offline = false;
  let retryTimer = null;
  phone.listen("resume", () => offline && workspace.compileNow());
  hooks.diagnosticsChanged = (list) => {
    const errors = list.filter((d) => d.severity === "error");
    offline = errors.some((d) => d.message.startsWith("failed to download"));
    clearTimeout(retryTimer);
    const retry = () => document.visibilityState === "visible" && workspace.compileNow();
    if (offline) retryTimer = setTimeout(retry, 10_000);
    firstError = errors[0] ?? null;
    clearTimeout(errorTimer);
    const show = (on) => {
      errorChip.hidden = !on;
      body.classList.remove("error-soon");
    };
    if (!firstError) return show(false);
    if (!errorChip.hidden || !body.classList.contains("writing")) show(true);
    else {
      body.classList.add("error-soon");
      errorTimer = setTimeout(show, 2000, true);
    }
    const where = firstError.line ? `Line ${firstError.line}` : "";
    const file = !firstError.untitled && firstError.path !== workspace.activePath ? firstError.file : ""; // prettier-ignore
    const place = [file, where].filter(Boolean).join(", ");
    errorChip.replaceChildren(
      icon("warning"),
      h(
        "span",
        {},
        h("b", {}, firstError.message),
        h("small", {}, [place, ...firstError.hints.slice(0, 1)].filter(Boolean).join(" · ")),
      ),
      errors.length > 1 ? h("i", {}, `+${errors.length - 1}`) : "",
    );
  };
  errorChip.addEventListener("mousedown", (e) => e.preventDefault());
  errorChip.addEventListener("click", () => {
    if (!firstError) return;
    if (workspace.viewMode === "preview") setMode("editor");
    workspace.goToDiagnostic(firstError);
  });

  // Where each file was left: the cursor, and what was at the top of the screen.
  let places = {};
  const relative = (path) => (project.root ? path.slice(project.root.length + 1) : path);
  let shownPath = null;

  function notePlace() {
    if (!shownPath || !project.kind || shownPath !== workspace.activePath) return;
    const box = view.scrollDOM.getBoundingClientRect();
    const seen = box.height ? view.posAtCoords({ x: box.left + 40, y: box.top + 8 }, false) : 0;
    places[relative(shownPath)] = { head: view.state.selection.main.head, top: seen };
  }
  const restored = new Set();
  hooks.projectState = () => {
    notePlace();
    return { places, fit: reader.fit };
  };
  hooks.stateRestored = (state) => {
    places = { ...state.places };
    restored.clear();
    reader.fit = state.fit;
  };
  hooks.fileShown = (path) => {
    shownPath = path;
    applyFocus(view);
    firstError = null;
    errorChip.hidden = true;
    const place = places[relative(path)];
    if (place && !restored.has(path)) {
      const at = (pos) => Math.max(0, Math.min(view.state.doc.length, pos));
      view.dispatch({
        selection: { anchor: at(place.head) },
        effects: EditorView.scrollIntoView(at(place.top), { y: "start" }),
      });
    }
    restored.add(path);
    stats.reset();
    reflectHistory();
    showTitle();
  };
  hooks.shown = (what) => {
    if (what === "home") {
      listen.stop();
      view.contentDOM.blur();
      screen.reflect();
      screen.nameNew().catch(failed);
    } else {
      showTitle();
      layoutChanged();
      updateShortcuts();
    }
  };
  hooks.settingChanged = (key) => {
    // A light theme chosen by day is the one for the day; a dark one is meant to stay.
    if (
      key === "theme" &&
      settings.followSystem &&
      matchMedia("(prefers-color-scheme: light)").matches
    ) {
      // prettier-ignore
      if (LIGHT_THEMES.has(settings.theme)) settings.lightTheme = settings.theme;
      else settings.followSystem = false;
      workspace.applySettings();
      workspace.saveSettings();
    }
    if (key === "autocorrect") view.dispatch({}); // takes up the new attributes
    if (key === "dailyGoal") screen.reflect();
    if (key === "liveMath") updateLens();
  };

  /** The last projects, on a long press on the app's icon. */
  async function updateShortcuts() {
    const recent = (await projects.list().catch(() => [])).filter((r) => r.exists && r.id !== notes.root); // prettier-ignore
    phone.shortcuts(recent.slice(0, 3).map(({ id, name }) => ({ id, name })));
  }

  /* =================================================================
     The app around it: the back gesture, coming and going, requests
     ----------------------------------------------------------------- */

  const escape = (target) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );

  /** One step back from whatever is on top. */
  function goBack() {
    const dialog = [...document.querySelectorAll("dialog[open]:not(.is-closing)")].at(-1);
    if (document.querySelector(".context-menu, .variants")) {
      escape(document);
      document.querySelector(".variants")?.remove();
    } else if (dialog) {
      const cancel = new Event("cancel", { cancelable: true });
      if (dialog.dispatchEvent(cancel)) dialog.close();
    } else if (document.querySelector(".quickpick-input")) {
      escape(document.querySelector(".quickpick-input"));
    } else if (document.querySelector(".modal-scrim")) escape(document);
    else if (home.visible) phone.leave();
    else if (searchPanelOpen(view.state)) closeSearchPanel(view);
    else if (listen.on) listen.stop();
    else if (isFocused()) focusMode(false);
    else if (workspace.viewMode === "preview") setMode("editor");
    else workspace.goHome();
  }
  phone.listen("back", goBack);

  /** Everything written down, as the app may not come back. */
  async function settle() {
    stats.settle();
    workspace.flushProjectState();
    await Promise.all([workspace.saveAll(), workspace.saveThumbnail()]);
    undos.keep(workspace.openStates());
    await phone.flush();
  }
  phone.listen("pause", () => settle().catch((e) => console.warn("settling failed:", e)));
  phone.listen("power", (event) => (saver = Boolean(event.saver)));
  // Whatever happens, the last minute's cursor and scroll aren't worth more than this.
  setInterval(() => document.visibilityState === "visible" && workspace.saveProjectState(), 30000);

  async function answer(request) {
    // To be looked at first: the keyboard was for something else.
    if (["project", "open"].includes(request.kind)) view.contentDOM.blur();
    try {
      if (request.kind === "note") notes.write();
      else if (request.kind === "page") await screen.blank();
      else if (request.kind === "share") notes.write(request);
      else if (request.kind === "failed") toast("That file couldn't be opened.");
      else if (request.kind === "project") {
        // Any app can ask for this, so it's only for what's in Projects.
        if (screen.isProject(request.path)) await workspace.openFolderProject(request.path);
      } else if (request.kind === "open") {
        const root = await phone.adopt(request.path);
        await workspace.openFolderProject(root);
      }
    } catch (e) {
      failed(e);
    }
  }

  phone.trash.prune().catch(() => {});

  /** Starts with what the app was opened for; or else, by `boot`, where it was left. */
  return async function start(boot) {
    const request = await phone.launched(answer);
    if (["page", "project", "open"].includes(request?.kind)) await answer(request);
    else if (request) answer(request); // a sheet, over whatever there is
    if (!project.kind) await boot();
  };
}
