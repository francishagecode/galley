// The projects screen: recent and pinned projects with a thumbnail of their
// first page, the ways to start something new, and the New Project dialog.
// Shown at launch when nothing was open, and on top of the open project when
// asked for, with a way back to it.

import { pickPackage } from "./insert.js";
import { ask, createProject, git, invoke, isPhone, open, paths, projects, reveal } from "./platform.js"; // prettier-ignore
import { check, h } from "./dom.js";
import { TEMPLATES } from "./templates.js";
import { showContextMenu, fuzzyScore, timeAgo } from "./ui.js";

const PARENT_KEY = "galley.newProjectParent";

const ICONS = {
  pin: '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 5 4 4H6l4-4z"/><path d="M12 13v7"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
  more: '<svg viewBox="0 0 24 24"><path d="M12 5h.01M12 12h.01M12 19h.01" stroke-width="2.6"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
};

/** Icons for the template cards: a sketch of each kind of page. */
const TEMPLATE_ART = {
  blank:
    '<svg viewBox="0 0 40 52"><rect x="1" y="1" width="38" height="50" rx="2"/><path d="M8 10h14"/></svg>',
  article:
    '<svg viewBox="0 0 40 52"><rect x="1" y="1" width="38" height="50" rx="2"/><path d="M12 8h16M14 12h12M8 18h24M8 22h24M8 26h18M8 32h24M8 36h24M8 40h20"/></svg>',
  book: '<svg viewBox="0 0 40 52"><rect x="5" y="1" width="34" height="50" rx="2"/><path d="M1 5v44a2 2 0 0 0 2 2h2"/><path d="M13 16h18M16 22h12"/></svg>',
  letter:
    '<svg viewBox="0 0 40 52"><rect x="1" y="1" width="38" height="50" rx="2"/><path d="M24 7h9M24 10h9M7 16h10M7 19h10M8 26h24M8 30h24M8 34h18M8 42h9"/></svg>',
};

/**
 * Wires up the projects screen in index.html. The callbacks open things;
 * `openProject` gets a record from `projects.list()`.
 */
const ACTIONS = [
  {
    id: "home-new",
    title: "New project",
    detail: "From a template",
    command: "file.newProject",
    icon: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  },
  {
    id: "home-open-folder",
    title: "Open folder",
    detail: "A project on disk",
    command: "file.openFolder",
    icon: ICONS.folder,
  },
  {
    id: "home-open-file",
    title: "Open file",
    detail: "A single .typ file",
    command: "file.open",
    icon: ICONS.file,
  },
  {
    id: "home-clone",
    title: "Clone",
    detail: "A Git repository",
    icon: '<svg viewBox="0 0 24 24"><path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>',
  },
  {
    id: "home-scratch",
    title: "Scratch document",
    detail: "Try something out",
    icon: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/></svg>',
  },
];

function buildHome() {
  const home = document.createElement("section");
  home.id = "home";
  home.className = "home";
  home.hidden = true;
  home.setAttribute("aria-label", "Projects");
  home.innerHTML = `
    <div class="home-titlebar" aria-hidden="true"></div>
    <button id="home-back" class="btn-ghost home-back" hidden>
      ${ICONS.back}<span class="home-back-label">Return</span><kbd>Esc</kbd>
    </button>
    <div class="home-inner">
      <header class="home-header">
        <h1 class="home-logo" aria-label="Galley"></h1>
      </header>
      <div class="home-actions">
        ${ACTIONS.map(
          (a) => `
          <button id="${a.id}" class="home-action">
            <span class="home-action-icon">${a.icon}</span>
            <span class="home-action-text"><b>${a.title}</b><small>${a.detail}</small></span>
            ${a.command ? `<kbd data-shortcut="${a.command}"></kbd>` : ""}
          </button>`,
        ).join("")}
      </div>
      <div class="home-search-row">
        <input id="home-search" class="home-search" type="search" placeholder="Search" spellcheck="false" aria-label="Search projects and what's in them" />
      </div>
      <section id="home-pinned-wrap" class="home-section" hidden>
        <h2>Pinned</h2>
        <div id="home-pinned" class="project-grid"></div>
      </section>
      <section id="home-recent-wrap" class="home-section" hidden>
        <h2>Recent</h2>
        <div id="home-recent" class="project-grid"></div>
      </section>
      <section id="home-found-wrap" class="home-section" hidden>
        <h2>In the text</h2>
        <div id="home-found" class="found-list"></div>
      </section>
      <p id="home-empty" class="home-empty" hidden>
        Projects you open show up here, with a preview of their first page.
      </p>
      <p id="home-no-match" class="home-empty" hidden>Nothing found.</p>
    </div>`;
  document.body.appendChild(home);
  return home;
}

/**
 * Builds the projects screen. The callbacks open things; `openProject` gets a
 * record from `projects.list()` (or `{ kind, id }` for a new project), and
 * `openAt` gets one with a file in it and an offset there, found in its text; and
 * `goBack` returns to the project that's still open underneath. `settings` has
 * whether new projects are tracked with Git, and how they keep media.
 * `projectMenu`, if any, shows what can be done with a project instead of a
 * context menu, and every card gets a button for it.
 */
export function createHome({
  openProject,
  openAt,
  openFolder,
  openFile,
  openScratch,
  cloneProject,
  goBack,
  projectMenu = null,
  settings,
}) {
  const homeEl = buildHome();
  const searchEl = document.getElementById("home-search");
  const pinnedWrap = document.getElementById("home-pinned-wrap");
  const pinnedEl = document.getElementById("home-pinned");
  const recentWrap = document.getElementById("home-recent-wrap");
  const recentEl = document.getElementById("home-recent");
  const foundWrap = document.getElementById("home-found-wrap");
  const foundEl = document.getElementById("home-found");
  const emptyEl = document.getElementById("home-empty");
  const noMatchEl = document.getElementById("home-no-match");
  const backEl = document.getElementById("home-back");
  let records = [];
  let listed = false; // until then, there may well be some
  let current = null; // the project open underneath: { id, name }

  backEl.addEventListener("click", () => goBack());

  document.getElementById("home-new").addEventListener("click", () => newProject());
  document.getElementById("home-open-folder").addEventListener("click", () => openFolder());
  document.getElementById("home-open-file").addEventListener("click", () => openFile());
  document.getElementById("home-clone").addEventListener("click", () => cloneProject());
  document.getElementById("home-scratch").addEventListener("click", () => openScratch());

  searchEl.addEventListener("input", () => {
    render();
    searchText();
  });
  searchEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchEl.value) {
      e.preventDefault();
      searchEl.value = "";
      render();
      searchText();
    } else if (e.key === "Enter") {
      const first = homeEl.querySelector(".project-card");
      if (first) activate(byId(first.dataset.id));
      else foundEl.querySelector("button")?.click();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      homeEl.querySelector(".project-card, .found-row")?.focus();
    }
  });

  homeEl.addEventListener("keydown", (e) => {
    // Escape goes back to the open project (once the filter box is clear).
    if (e.key === "Escape" && current && !e.defaultPrevented) {
      e.preventDefault();
      goBack();
      return;
    }
    // "/" or just typing on the screen goes to the filter box.
    if (e.target === searchEl || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "/" || (e.key.length === 1 && /\S/.test(e.key) && !e.target.closest("input"))) {
      if (e.key === "/") e.preventDefault();
      searchEl.focus();
    }
  });

  const byId = (id) => records.find((r) => r.id === id);

  async function refresh() {
    try {
      records = await projects.list();
    } catch (e) {
      console.warn("listing projects failed:", e);
      records = [];
    }
    listed = true;
    render();
  }

  function render() {
    const query = searchEl.value.trim();
    const visible = records
      .map((r) => ({ r, score: fuzzyScore(query, `${r.name} ${r.location}`) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => (query ? b.score - a.score : 0))
      .map((x) => x.r);
    const pinned = visible.filter((r) => r.pinned);
    const recent = visible.filter((r) => !r.pinned);
    pinnedEl.replaceChildren(...pinned.map(card));
    recentEl.replaceChildren(...recent.map(card));
    pinnedWrap.hidden = pinned.length === 0;
    recentWrap.hidden = recent.length === 0;
    emptyEl.hidden = !listed || records.length > 0;
    noMatchEl.hidden = records.length === 0 || visible.length > 0 || found.length > 0 || searching;
    searchEl.parentElement.hidden = records.length < (isPhone ? 4 : 2);
  }

  /* ----- In what's written ----- */

  let found = [];
  let searching = null; // a timer, and then what's being looked for

  function searchText() {
    const query = searchEl.value.trim();
    clearTimeout(searching);
    searching = null;
    // One letter is everywhere, but one of Chinese is a word.
    if (query.length < 2 && !/\p{Lo}/u.test(query)) return showFound([]);
    searching = setTimeout(async () => {
      const asked = (searching = { query });
      const roots = records.filter((r) => r.exists).map((r) => r.id);
      const result = await invoke("search_projects", { roots, query }).catch(() => []);
      if (searching !== asked) return;
      searching = null;
      showFound(result);
    }, 200);
  }

  function showFound(result) {
    found = result;
    foundEl.replaceChildren(...found.map(foundRow));
    foundWrap.hidden = !found.length;
    render();
  }

  function foundRow(match) {
    const record = byId(match.root);
    const inside = match.rel_path && match.rel_path !== "main.typ" ? ` · ${match.rel_path}` : "";
    const more = match.more ? h("small", {}, `+${match.more}`) : "";
    return h(
      "button",
      { type: "button", class: "found-row", on: { click: () => openAt(record, match) } },
      h("span", { class: "found-name" }, h("b", {}, record.name), inside, more),
      h("span", { class: "found-text" }, match.before, h("mark", {}, match.found), match.after),
    );
  }

  function card(r) {
    const el = document.createElement("div");
    el.className = "project-card";
    el.classList.toggle("is-missing", !r.exists);
    el.classList.toggle("is-pinned", r.pinned);
    el.classList.toggle("is-current", r.id === current?.id);
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.dataset.id = r.id;
    el.title = r.id;

    const thumb = document.createElement("div");
    thumb.className = "project-thumb";
    if (r.thumb && r.exists) {
      const img = new Image();
      img.alt = "";
      img.draggable = false;
      img.src = r.thumb;
      img.onerror = () => img.replaceWith(placeholder(r));
      thumb.appendChild(img);
    } else {
      thumb.appendChild(placeholder(r));
    }

    const meta = document.createElement("div");
    meta.className = "project-meta";
    const name = document.createElement("div");
    name.className = "project-name";
    name.innerHTML = r.kind === "file" ? ICONS.file : ICONS.folder;
    name.append(r.name);
    const where = document.createElement("div");
    where.className = "project-path";
    where.textContent = r.location;
    const when = document.createElement("div");
    when.className = "project-time";
    when.textContent =
      r.id === current?.id ? "Open now" : r.exists ? timeAgo(r.lastOpened) : "Not found";
    meta.append(name, where, when);

    const tools = document.createElement("div");
    tools.className = "project-tools";
    if (projectMenu) tools.append(tool(ICONS.more, "More", "more", () => projectMenu(r)));
    else
      tools.append(
        tool(ICONS.pin, r.pinned ? "Unpin" : "Pin to top", "pin", () => setPinned(r, !r.pinned)),
        tool(ICONS.close, "Remove from recents", "remove", () => remove(r)),
      );

    el.append(thumb, meta, tools);
    el.addEventListener("click", () => activate(r));
    el.addEventListener("keydown", (e) => onCardKey(e, r, el));
    el.addEventListener("contextmenu", (e) => {
      if (projectMenu) {
        e.preventDefault();
        projectMenu(r);
        return;
      }
      showContextMenu(e, [
        { label: "Open", action: () => activate(r), disabled: !r.exists },
        { label: r.pinned ? "Unpin" : "Pin to Top", action: () => setPinned(r, !r.pinned) },
        { label: "Show in File Manager", action: () => reveal(r.id), disabled: !r.exists },
        "-",
        { label: "Remove from Recents", action: () => remove(r) },
      ]);
    });
    return el;
  }

  function placeholder(r) {
    const el = document.createElement("div");
    el.className = "thumb-empty";
    el.textContent =
      r.name
        .replace(/\.typ$/i, "")
        .slice(0, 1)
        .toUpperCase() || "?";
    return el;
  }

  function tool(icon, label, cls, action) {
    const b = document.createElement("button");
    b.className = `card-tool ${cls}`;
    b.innerHTML = icon;
    b.setAttribute("aria-label", label);
    b.dataset.tip = label;
    b.tabIndex = -1;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      action();
    });
    return b;
  }

  function onCardKey(e, r, el) {
    if (e.target !== el) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activate(r);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(r);
    } else if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      moveFocus(el, e.key);
    }
  }

  // Arrow keys move to the nearest card in that direction.
  function moveFocus(from, key) {
    const a = from.getBoundingClientRect();
    const cx = a.left + a.width / 2;
    const cy = a.top + a.height / 2;
    let best = null;
    let bestDist = Infinity;
    for (const el of homeEl.querySelectorAll(".project-card")) {
      if (el === from) continue;
      const b = el.getBoundingClientRect();
      const dx = b.left + b.width / 2 - cx;
      const dy = b.top + b.height / 2 - cy;
      const ok =
        (key === "ArrowRight" && dx > 1 && Math.abs(dy) < a.height / 2) ||
        (key === "ArrowLeft" && dx < -1 && Math.abs(dy) < a.height / 2) ||
        (key === "ArrowDown" && dy > 1) ||
        (key === "ArrowUp" && dy < -1);
      const dist = Math.abs(dx) + Math.abs(dy) * 2;
      if (ok && dist < bestDist) {
        best = el;
        bestDist = dist;
      }
    }
    if (best) best.focus();
    else if (key === "ArrowUp") searchEl.focus();
  }

  async function activate(r) {
    if (!r) return;
    if (!r.exists) {
      const drop = await ask({
        message: `“${r.name}” can't be found.`,
        detail: `It was at ${r.id}. It may have been moved, renamed or deleted.`,
        confirm: "Remove from Recents",
        cancel: "Keep",
      });
      if (drop) remove(r);
      return;
    }
    openProject(r);
  }

  async function setPinned(r, pinned) {
    await projects.update(r.id, { pinned });
    refresh();
  }

  async function remove(r) {
    await projects.remove(r.id);
    records = records.filter((x) => x !== r);
    render();
  }

  /* ---- New project ---------------------------------------------------- */

  async function newProject() {
    let parent;
    try {
      parent = localStorage.getItem(PARENT_KEY);
    } catch {}
    if (!parent) parent = (await paths()).documents;
    let template = TEMPLATES[0];

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    const dialog = document.createElement("form");
    dialog.className = "modal new-project";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", "New project");
    dialog.innerHTML = `
      <h2>New project</h2>
      <div class="template-grid" role="radiogroup" aria-label="Template"></div>
      <label class="field">
        <span>Name</span>
        <input name="name" required spellcheck="false" autocomplete="off" />
      </label>
      <div class="field" ${isPhone ? "hidden" : ""}>
        <span>Location</span>
        <div class="location">
          <span class="location-path"></span>
          <button type="button" class="ghost-btn" data-action="browse">Change…</button>
        </div>
      </div>
      <p class="modal-error" role="alert" hidden></p>
      <div class="modal-actions">
        <button type="button" class="ghost-btn" data-action="cancel">Cancel</button>
        <button type="submit" class="primary-btn">Create</button>
      </div>`;
    scrim.appendChild(dialog);
    document.body.appendChild(scrim);

    // Git, when there is one: on or off, and how to keep images.
    const track = check("Keep its versions with Git", settings.gitNewProjects);
    const media = h(
      "select",
      { "aria-label": "Images and other media" },
      h("option", { value: "git" }, "Images with the text"),
      h("option", { value: "lfs" }, "Images in Git LFS"),
      h("option", { value: "local" }, "Images not in Git"),
    );
    media.value = settings.gitMedia;
    const gitRow = h("div", { class: "git-new-project", hidden: true }, track, media);
    track.input.addEventListener("change", () => (media.hidden = !track.input.checked));
    media.hidden = !track.input.checked;
    dialog.querySelector(".modal-error").before(gitRow);
    git("tools").then(
      (tools) => {
        gitRow.hidden = !tools.git;
        if (tools.lfs) return;
        const lfs = media.querySelector("[value=lfs]");
        lfs.disabled = true;
        lfs.textContent += " (not installed)";
        if (media.value === "lfs" || !media.value) media.value = "git";
      },
      (e) => console.warn("looking for Git failed:", e),
    );

    const grid = dialog.querySelector(".template-grid");
    const nameEl = dialog.querySelector("input[name=name]");
    const pathEl = dialog.querySelector(".location-path");
    const errorEl = dialog.querySelector(".modal-error");
    let nameTouched = false;

    for (const t of TEMPLATES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "template-card";
      b.setAttribute("role", "radio");
      b.dataset.id = t.id;
      b.innerHTML = `<span class="template-art">${TEMPLATE_ART[t.id] ?? ""}</span>`;
      const label = document.createElement("span");
      label.className = "template-label";
      label.textContent = t.label;
      const desc = document.createElement("span");
      desc.className = "template-desc";
      desc.textContent = t.description;
      b.append(label, desc);
      b.addEventListener("click", () => choose(t));
      b.addEventListener("dblclick", () => dialog.requestSubmit());
      grid.appendChild(b);
    }

    // The user's own, with a menu to let go of one.
    projects.templates().then((own) => {
      for (const { id, name, picture } of own) {
        const card = h(
          "button",
          {
            type: "button",
            class: "template-card is-own",
            role: "radio",
            "aria-checked": "false",
            "data-id": id,
            title: name,
            on: {
              click: () => choose({ id, name, own: id }),
              dblclick: () => dialog.requestSubmit(),
              contextmenu: (e) =>
                showContextMenu(e, [{ label: "Delete Template…", action: () => letGo(id, name) }]),
            },
          },
          h("span", { class: "template-art" }, picture && h("img", { src: picture, alt: "" })),
          h("span", { class: "template-label" }, name),
          h("span", { class: "template-desc" }, "Your template"),
        );
        universe.before(card);
      }
    }, console.warn);

    async function letGo(id, name) {
      const sure = await ask({
        message: `Delete the template "${name}"?`,
        detail: "Projects that were made from it stay as they are.",
        confirm: "Delete",
      });
      if (!sure) return;
      await projects.removeTemplate(id);
      grid.querySelector(`[data-id="${id}"]`)?.remove();
      if (template.id === id) choose(TEMPLATES[0]);
    }

    // One of the templates that come with packages: this card says which.
    const universe = h("button", {
      type: "button",
      class: "template-card is-wide",
      role: "radio",
      "data-id": "universe",
      on: { click: chooseFromUniverse },
    });
    grid.append(universe);

    function describeUniverse(it, picture) {
      universe.replaceChildren(
        h("span", { class: "template-art" }, picture && h("img", { src: picture, alt: "" })),
        h(
          "span",
          { class: "template-text" },
          h("span", { class: "template-label" }, it?.name ?? "From Typst Universe…"),
          h(
            "span",
            { class: "template-desc" },
            it?.description ?? "Templates for journals, theses, slides and more, made by others",
          ),
        ),
      );
    }
    describeUniverse(null);

    async function chooseFromUniverse() {
      errorEl.hidden = true;
      try {
        const packages = (await invoke("list_packages")).filter((it) => it.template);
        const chosen = await pickPackage(packages, "Start from a template of Typst Universe…");
        if (!chosen) return;
        const { name, version, description } = chosen;
        choose({ id: "universe", name, package: name });
        describeUniverse({ name, description });
        nameEl.focus();
        const picture = await invoke("template_thumbnail", { name, version });
        if (picture && template.package === name) describeUniverse({ name, description }, picture);
      } catch (e) {
        errorEl.textContent = e.message ?? String(e);
        errorEl.hidden = false;
      }
    }

    function choose(t) {
      template = t;
      for (const b of grid.children) {
        b.setAttribute("aria-checked", String(b.dataset.id === t.id));
        b.classList.toggle("is-active", b.dataset.id === t.id);
      }
      if (!nameTouched) nameEl.value = t.name;
      showPath();
    }

    function showPath() {
      const name = nameEl.value.trim();
      pathEl.textContent = name ? `${parent.replace(/[\\/]$/, "")}/${name}` : parent;
      pathEl.title = pathEl.textContent;
    }

    nameEl.addEventListener("input", () => {
      nameTouched = true;
      errorEl.hidden = true;
      showPath();
    });

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey, true);
    }
    function onKey(e) {
      // Unless it's for the list of templates over it.
      if (e.key === "Escape" && !document.querySelector(".quickpick")) {
        e.preventDefault();
        close();
      }
    }
    document.addEventListener("keydown", onKey, true);

    dialog.addEventListener("click", async (e) => {
      const action = e.target.closest("[data-action]")?.dataset.action;
      if (action === "cancel") close();
      if (action === "browse") {
        const chosen = await open({
          directory: true,
          defaultPath: parent,
          title: "Create the project in…",
        });
        if (chosen) {
          parent = chosen;
          showPath();
        }
      }
    });
    scrim.addEventListener("pointerdown", (e) => {
      if (e.target === scrim) close();
    });

    dialog.addEventListener("submit", async (e) => {
      e.preventDefault();
      const submit = dialog.querySelector("[type=submit]");
      submit.disabled = true;
      if (template.package) submit.textContent = "Downloading…";
      try {
        const root = await createProject({
          parent,
          name: nameEl.value,
          files: template.files,
          template: template.package,
          own: template.own,
        });
        if (!gitRow.hidden && track.input.checked) await startTracking(root, media.value);
        try {
          localStorage.setItem(PARENT_KEY, parent);
        } catch {}
        close();
        openProject({ kind: "folder", id: root });
      } catch (err) {
        errorEl.textContent = String(err);
        errorEl.hidden = false;
        submit.disabled = false;
        submit.textContent = "Create";
        nameEl.focus();
      }
    });

    choose(template);
    if (isPhone) return; // the keyboard would hide the templates
    nameEl.focus();
    nameEl.select();
  }

  /** Tracks a new project with Git; it's there without, so failing only warns. */
  async function startTracking(root, media, message = `Start ${root.split(/[\\/]/).pop()}`) {
    try {
      // In a folder that's in a repository already, it's part of that one.
      if (await git("isTracked", root)) return;
      await git("init", root, { media, message });
    } catch (e) {
      await ask({
        type: "warning",
        message: "The project was made, but Git couldn't start in it.",
        detail: e.message,
        buttons: ["OK"],
      });
    }
  }

  return {
    /** Shows the screen; `open` is the project still open underneath, if any. */
    show({ open = null } = {}) {
      current = open;
      backEl.hidden = !open;
      backEl.title = open ? `Return to ${open.name}` : "";
      homeEl.hidden = false;
      document.body.classList.add("home-visible");
      searchEl.value = "";
      searchText();
      refresh().then(() => {
        if (homeEl.hidden || isPhone) return;
        (homeEl.querySelector(".project-card") ?? document.getElementById("home-new")).focus();
      });
    },
    hide() {
      homeEl.hidden = true;
      current = null;
      document.body.classList.remove("home-visible");
    },
    get visible() {
      return !homeEl.hidden;
    },
    newProject,
    startTracking,
    refresh,
  };
}
