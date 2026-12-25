// What the phone adds to the projects screen: writing a note without opening
// anything, one button for everything new, and looking after the projects, which
// on the desktop is the file manager's job.
import { ask, invoke, projects } from "../platform.js";
import { h } from "../dom.js";
import { timeAgo } from "../ui.js";
import { onHold } from "./hold.js";
import { icon } from "./icons.js";
import { nameFrom } from "./names.js";
import { actionSheet, openSheet, promptSheet, toast } from "./sheet.js";

const UNNAMED_KEY = "galley.unnamed.v1";
const BLANK = "= \n";
const FIRST_VERSION = "Start"; // before it has a name
const NEW_LOG = /^.*\): Start\n$/; // Git's log when there's no other

export function createProjects({ workspace, notes, stats, undos }) {
  const { home, project } = workspace;
  const { phone } = window.galley;
  const say = (e) => toast(String(e.message ?? e));

  /* ----- The screen ----- */

  const today = h("button", { type: "button", class: "home-today", on: { click: () => stats.show() } }); // prettier-ignore
  const more = h("button", { type: "button", class: "icon-btn", "aria-label": "More", on: { click: menu } }, icon("more")); // prettier-ignore
  const logo = h("h1", { class: "home-logo", "aria-label": "Galley" });
  const top = h("div", { class: "home-top" }, logo, h("span", { class: "spacer" }), today, more);
  const capture = h(
    "button",
    { type: "button", class: "capture", on: { click: () => notes.write() } },
    icon("note"),
    h("span", {}, "What's on your mind?"),
  );
  const add = h("button", { type: "button", class: "add-btn", "aria-label": "New project" }, icon("plus")); // prettier-ignore
  // Held, it doesn't ask what.
  let held = false;
  onHold(add, () => {
    held = true;
    if (workspace.settings.haptics) phone.haptic("hold");
    blank();
  });
  add.addEventListener("pointerdown", () => (held = false));
  add.addEventListener("click", () => held || start());
  add.addEventListener("contextmenu", (e) => e.preventDefault());
  const homeEl = document.getElementById("home");
  homeEl.prepend(top);
  homeEl.append(h("div", { class: "home-bottom" }, capture, add));
  document.getElementById("home-empty").replaceChildren(
    h("b", {}, "Nothing written yet"),
    "Start with a blank page, or note down a thought below. Everything stays on this device.",
    h("button", { type: "button", class: "primary-btn", on: { click: () => blank() } }, icon("pen"), "Start writing"), // prettier-ignore
  );

  function reflect() {
    const goal = workspace.settings.dailyGoal;
    const { today: words, streak } = stats;
    today.hidden = !words && streak < 2;
    today.replaceChildren(
      icon("flame"),
      `${words.toLocaleString()}${goal ? ` / ${goal}` : ""} words today`,
    );
  }

  /* ----- Blank pages -----
     They open right away, with the cursor in the title. The project is called what
     the page is, from when it's left; one that's left empty isn't kept. */

  let unnamed = [];
  try {
    unnamed = JSON.parse(localStorage.getItem(UNNAMED_KEY)) ?? [];
  } catch {}
  const setUnnamed = (list) => {
    unnamed = list;
    try {
      localStorage.setItem(UNNAMED_KEY, JSON.stringify(list));
    } catch {}
  };
  const named = (root) => setUnnamed(unnamed.filter((other) => other !== root));
  let tracking = Promise.resolve();

  async function blank() {
    try {
      const { projectsDir } = phone;
      const name = await phone.freeName(projectsDir, "Untitled");
      const files = { "main.typ": BLANK };
      const root = await window.galley.createProject({ parent: projectsDir, name, files });
      setUnnamed([...unnamed, root]);
      if (!(await workspace.openFolderProject(root))) return;
      workspace.setViewMode("editor");
      const { view, settings } = workspace;
      view.dispatch({ selection: { anchor: 2 } });
      view.focus();
      phone.keyboard(true);
      if (settings.gitNewProjects)
        tracking = home.startTracking(root, settings.gitMedia, FIRST_VERSION);
    } catch (e) {
      say(e);
    }
  }

  /** Names the blank pages that were left, or lets go of those with nothing in them. */
  async function nameNew() {
    if (!unnamed.length) return;
    await tracking;
    for (const root of [...unnamed]) {
      const file = `${root}/main.typ`;
      const open = project.root === root;
      const text =
        (open ? workspace.textOf(file) : null) ?? (await phone.readFile(file).catch(() => null));
      if (typeof text !== "string") {
        named(root);
        continue;
      }
      const name = nameFrom(text);
      const empty = text.trim() === BLANK.trim() || !text.trim();
      const files = empty ? await invoke("list_project_files", { root }).catch(() => []) : [];
      const alone = !files.some((other) => !other.is_dir && other.path !== file);
      if (!name && !(empty && alone)) continue;
      if (!home.visible || !(await letGo(root))) continue;
      named(root);
      if (name) await renameTo(root, await phone.freeName(phone.projectsDir, name));
      else {
        // For good, unless there once was something, which its versions have.
        const versions = await phone.readFile(`${root}/.git/logs/HEAD`).catch(() => "");
        const item = await phone.deleteProject(root);
        if (!versions || NEW_LOG.test(versions)) await phone.trash.remove(item);
      }
      home.refresh();
    }
  }

  /** What to call the open project, which may not have got a name yet. */
  function title() {
    const { root, entry } = project;
    const text = unnamed.includes(root) && workspace.textOf(entry);
    return (text && nameFrom(text.slice(0, 2000))) || nameOf(root);
  }

  /** Everything new, in one place. */
  function start() {
    actionSheet({
      title: "New",
      items: [
        {
          icon: "pen",
          label: "Blank page",
          detail: "Just write. Or hold the + next time",
          action: blank,
        },
        {
          icon: "outline",
          label: "From a template",
          detail: "Article, book or letter",
          action: () => home.newProject(),
        },
        "-",
        {
          icon: "files",
          label: "Open a file",
          detail: "Typst, Markdown, or a project as a ZIP archive",
          action: () => openPicked(() => phone.pickProject()),
        },
        {
          icon: "folder",
          label: "Copy a folder",
          detail: "From this device or a cloud drive",
          action: () => openPicked(() => window.galley.open({ directory: true })),
        },
        {
          icon: "branch",
          label: "Clone from Git",
          detail: "GitHub or another server",
          action: () => document.getElementById("home-clone").click(),
        },
      ],
    });
  }

  async function openPicked(pick) {
    try {
      const root = await pick();
      if (root) await workspace.openFolderProject(root);
    } catch (e) {
      say(e);
    }
  }

  function menu() {
    actionSheet({
      items: [
        { icon: "settings", label: "Settings", action: () => workspace.openSettings() },
        { icon: "flame", label: "Words written", action: () => stats.show() },
        { icon: "trash", label: "Trash", action: showTrash },
        {
          icon: "folder",
          label: "Show the files",
          detail: "In the Files app",
          action: () => window.galley.reveal(phone.projectsDir),
        },
      ],
    });
  }

  /* ----- One project ----- */

  const nameOf = (id) => id.split("/").pop();
  /** Whether it's one of ours, in the Projects folder, and not just seen here once. */
  const isProject = (root) =>
    root.startsWith(`${phone.projectsDir}/`) && !root.split("/").includes("..");
  const isOurs = (record) => isProject(record.id);

  /** Closes the project if it's the one open, saving it; whether that worked. */
  async function letGo(id) {
    if (project.id !== id) return true;
    if (!(await workspace.settleUnsaved())) return false;
    workspace.closeProject();
    return true;
  }

  async function renameTo(root, name) {
    const id = await phone.renameProject(root, name);
    undos.moved(root, id);
    return id;
  }

  async function rename(record) {
    const name = await promptSheet({ title: "Rename the project", value: record.name });
    if (!name || name === record.name) return;
    named(record.id);
    const wasOpen = project.id === record.id;
    if (!(await letGo(record.id))) return;
    try {
      const id = await renameTo(record.id, name);
      if (wasOpen && !home.visible) await workspace.openFolderProject(id);
      else home.refresh();
    } catch (e) {
      say(e);
      if (wasOpen) await workspace.openFolderProject(record.id);
    }
  }

  async function duplicate(record) {
    if (project.id === record.id) await workspace.saveAll();
    try {
      const id = await phone.duplicateProject(record.id);
      home.refresh();
      toast(`Copied as ${nameOf(id)}`);
    } catch (e) {
      say(e);
    }
  }

  async function remove(record) {
    if (!(await letGo(record.id))) return;
    try {
      const item = await phone.deleteProject(record.id);
      undos.forget(record.id);
      home.refresh();
      toast(`${record.name} is in the trash`, {
        label: "Undo",
        run: async () => {
          await phone.trash.restore(item);
          home.refresh();
        },
      });
      if (!home.visible) home.show();
    } catch (e) {
      say(e);
    }
  }

  async function shareProject(record) {
    try {
      if (project.id === record.id) await workspace.saveAll();
      const to = `${await phone.outbox()}/${record.name}.zip`;
      await phone.zip(record.id, to);
      await phone.share([to], record.name);
    } catch (e) {
      say(e);
    }
  }

  function projectMenu(record) {
    const ours = isOurs(record);
    actionSheet({
      title: record.name,
      items: [
        {
          icon: "pin",
          label: record.pinned ? "Unpin" : "Pin to the top",
          action: async () => {
            await projects.update(record.id, { pinned: !record.pinned });
            home.refresh();
          },
        },
        { icon: "zip", label: "Share as a ZIP archive", action: () => shareProject(record) },
        "-",
        ours && { icon: "rename", label: "Rename", action: () => rename(record) },
        ours && { icon: "duplicate", label: "Duplicate", action: () => duplicate(record) },
        ours && {
          icon: "trash",
          label: "Move to the trash",
          danger: true,
          action: () => remove(record),
        },
        !ours && {
          icon: "close",
          label: "Remove from this list",
          action: async () => {
            await projects.remove(record.id);
            home.refresh();
          },
        },
      ],
    });
  }

  /* ----- The trash ----- */

  async function showTrash() {
    const list = h("div", { class: "sheet-group" });
    const empty = h("button", { type: "button", class: "ghost-btn wide" }, "Empty the trash");
    const sheet = openSheet({
      title: "Trash",
      className: "is-tall",
      body: [
        h("p", { class: "sheet-hint" }, "What's in here goes for good after 30 days."),
        list,
        empty,
      ],
    });
    async function draw() {
      const items = await phone.trash.list();
      empty.hidden = !items.length;
      if (!items.length) list.replaceChildren(h("p", { class: "sheet-empty" }, "Nothing here."));
      else {
        list.replaceChildren(
          ...items.map((item) =>
            h(
              "div",
              { class: "sheet-row" },
              icon(item.folder ? "folder" : "files"),
              h(
                "span",
                { class: "sheet-row-text" },
                h("b", {}, item.name),
                h("small", {}, timeAgo(item.at)),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn-ghost",
                  on: {
                    click: async () => {
                      try {
                        await phone.trash.restore(item.id);
                        home.refresh();
                        workspace.refreshProjectFiles();
                        toast(`${item.name} is back`);
                      } catch (e) {
                        say(e);
                      }
                      draw();
                    },
                  },
                },
                "Put back",
              ),
            ),
          ),
        );
      }
    }
    empty.addEventListener("click", async () => {
      const ok = await ask({
        type: "warning",
        message: "Delete everything in the trash?",
        detail: "This can't be undone.",
        confirm: "Delete",
        cancel: "Cancel",
      });
      if (!ok) return;
      await phone.trash.empty();
      draw();
    });
    draw();
    return sheet;
  }

  window.addEventListener("galley:projects", () => home.visible && home.refresh());

  return {
    reflect,
    isProject,
    projectMenu,
    start,
    blank,
    nameNew,
    title,
    rename,
    showTrash,
    nameOf,
  };
}
