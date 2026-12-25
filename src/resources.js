// The resources panel: the project's images as a grid of thumbnails, grouped
// by folder. Drag one into the editor or onto a page of the preview to place
// it; double-click to put it at the cursor; click to find where it's used.
// Thumbnails come from the engine (see `galley-asset:` in electron/main.js),
// so they look as the image will in the document.

import { assetThumbUrl, isPhone } from "./platform.js";
import { showContextMenu } from "./ui.js";

/** The drag type of an image from the panel: its path. */
export const ASSET_MIME = "application/x-galley-asset";

/** Files Typst can show as images. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg|pdf)$/i;

/** Thumbnail sizes, in CSS pixels. */
const SIZES = { s: 64, m: 92, l: 136 };

/** `file` as a Typst path from the project's root: `/images/goblin.png`. */
export function typstPath(file, root) {
  const rel = file.slice(root.length).replace(/\\/g, "/").replace(/^\/*/, "");
  return `/${rel}`;
}

/** `text` as a Typst string literal. */
export function typstString(text) {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// The image being dragged out of the panel, which drop targets can't read
// from the drag event until it's dropped.
let dragging = null;

/** The image being dragged from the panel (`{ path, ratio }`), or null. */
export function draggedAsset() {
  return dragging;
}

/**
 * Builds the panel in `el`. The callbacks get an asset `{ path, rel, name,
 * ratio }` (ratio: width / height, once its thumbnail has loaded):
 * `onInsert(asset, style)`, `onFind(asset)`, `onReveal(path)`,
 * `onTrash(asset)`, `onImport(paths)` for files dropped on the panel, and
 * `onAdd()` for its add button. `size` ("s", "m" or "l") and `onSize` keep the
 * thumbnail size.
 */
export function createResources(el, options) {
  const { onInsert, onFind, onReveal, onTrash, onImport, onAdd } = options;
  let size = SIZES[options.size] ? options.size : "m";
  let root = null;
  let assets = [];
  let used = new Set();
  let query = "";
  const ratios = new Map(); // path → width / height, as thumbnails load

  el.classList.add("resources");
  const tools = document.createElement("div");
  tools.className = "resources-tools";
  const filter = document.createElement("input");
  filter.className = "resources-filter";
  filter.type = "search";
  filter.placeholder = "Filter images";
  filter.spellcheck = false;
  filter.setAttribute("aria-label", "Filter images");
  const sizeBtn = iconButton(
    "Thumbnail size",
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  );
  const addBtn = iconButton("Add images…", '<path d="M12 5v14M5 12h14"/>');
  tools.append(filter, sizeBtn, addBtn);
  const list = document.createElement("div");
  list.className = "resources-list";
  const empty = document.createElement("div");
  empty.className = "resources-empty";
  el.replaceChildren(tools, list, empty);

  function iconButton(label, paths) {
    const button = document.createElement("button");
    button.className = "icon-btn sm";
    button.dataset.tip = label;
    button.dataset.tipPos = "left";
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg viewBox="0 0 24 24">${paths}</svg>`;
    return button;
  }

  function asset(path) {
    const a = assets.find((x) => x.path === path);
    return a && { ...a, ratio: ratios.get(path) ?? null };
  }

  function thumbPixels() {
    const want = SIZES[size] * (window.devicePixelRatio || 1);
    return [128, 256, 512].find((n) => n >= want) ?? 512;
  }

  function render() {
    el.style.setProperty("--thumb", `${SIZES[size]}px`);
    el.dataset.size = size;
    const q = query.trim().toLowerCase();
    const shown = q ? assets.filter((a) => a.rel.toLowerCase().includes(q)) : assets;
    tools.hidden = root === null;
    filter.hidden = assets.length <= 12;
    empty.hidden = shown.length > 0;
    empty.replaceChildren();
    if (!root) {
      empty.append(paragraph("Open a folder to collect its images here."));
    } else if (!assets.length) {
      empty.append(
        paragraph(
          isPhone
            ? "Photos and pictures you add show up here, to use as often as you like."
            : "Drop images here, or paste one into the editor, to add them to the project.",
        ),
      );
      const add = document.createElement("button");
      add.className = "btn-outline sm";
      add.textContent = "Add images…";
      add.addEventListener("click", () => onAdd());
      empty.append(add);
    } else if (!shown.length) {
      empty.append(paragraph("No images match."));
    }

    const px = thumbPixels();
    const groups = new Map();
    for (const a of shown) {
      if (!groups.has(a.dir)) groups.set(a.dir, []);
      groups.get(a.dir).push(a);
    }
    const frag = document.createDocumentFragment();
    for (const [dir, items] of groups) {
      if (groups.size > 1 || dir) {
        const label = document.createElement("div");
        label.className = "resources-group";
        label.textContent = dir || "Project folder";
        frag.append(label);
      }
      const grid = document.createElement("div");
      grid.className = "resources-grid";
      for (const a of items) grid.append(tile(a, px));
      frag.append(grid);
    }
    list.replaceChildren(frag);
  }

  function paragraph(text) {
    return Object.assign(document.createElement("p"), { textContent: text });
  }

  function tile(a, px) {
    const button = document.createElement("button");
    button.className = "asset";
    button.draggable = true;
    button.dataset.path = a.path;
    button.classList.toggle("is-used", used.has(a.path));
    button.title = `${a.rel}\nDouble-click to insert at the cursor, or drag onto a page.`;
    const frame = document.createElement("span");
    frame.className = "asset-thumb";
    const img = new Image();
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    img.loading = "lazy";
    img.addEventListener("load", () => {
      if (img.naturalHeight) ratios.set(a.path, img.naturalWidth / img.naturalHeight);
    });
    img.addEventListener("error", () => {
      button.classList.add("is-broken");
      frame.dataset.ext = a.name.split(".").pop().toUpperCase();
    });
    img.src = assetThumbUrl(a.path, px, a.modified);
    frame.append(img);
    const name = document.createElement("span");
    name.className = "asset-name";
    name.textContent = a.name;
    const dot = document.createElement("span");
    dot.className = "asset-used";
    dot.title = "In the document";
    button.append(frame, name, dot);
    return button;
  }

  // --- Interaction ------------------------------------------------------------

  const tileOf = (e) => e.target.closest?.(".asset");

  list.addEventListener("dragstart", (e) => {
    const t = tileOf(e);
    if (!t) return;
    const a = asset(t.dataset.path);
    dragging = a;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(ASSET_MIME, a.path);
    // Elsewhere (another app, a text field), it drops as the Typst for it.
    e.dataTransfer.setData("text/plain", `#image(${typstString(typstPath(a.path, root))})`);
    const img = t.querySelector("img");
    if (img?.complete && img.naturalWidth) {
      e.dataTransfer.setDragImage(img, img.width / 2, img.height / 2);
    }
    t.classList.add("is-dragging");
  });
  list.addEventListener("dragend", (e) => {
    dragging = null;
    tileOf(e)?.classList.remove("is-dragging");
  });

  list.addEventListener("click", (e) => {
    const t = tileOf(e);
    if (t) onFind(asset(t.dataset.path));
  });
  list.addEventListener("dblclick", (e) => {
    const t = tileOf(e);
    if (t) onInsert(asset(t.dataset.path), "inline");
  });
  list.addEventListener("keydown", (e) => {
    const t = tileOf(e);
    if (t && e.key === "Enter") {
      e.preventDefault();
      onInsert(asset(t.dataset.path), "inline");
    }
  });
  list.addEventListener("contextmenu", (e) => {
    const t = tileOf(e);
    if (!t) return;
    const a = asset(t.dataset.path);
    showContextMenu(e, [
      { label: "Insert at Cursor", action: () => onInsert(a, "inline") },
      { label: "Insert as Figure", action: () => onInsert(a, "figure") },
      { label: "Insert as Full Page", action: () => onInsert(a, "page") },
      "-",
      { label: "Show Where It's Used", action: () => onFind(a), disabled: !used.has(a.path) },
      { label: "Copy Typst Path", action: () => copy(typstPath(a.path, root)) },
      { label: "Show in File Manager", action: () => onReveal(a.path) },
      "-",
      { label: "Move to Trash", action: () => onTrash(a) },
    ]);
  });

  function copy(text) {
    navigator.clipboard?.writeText(text).catch(() => {});
  }

  filter.addEventListener("input", () => {
    query = filter.value;
    render();
  });
  sizeBtn.addEventListener("click", () => {
    size = { s: "m", m: "l", l: "s" }[size];
    options.onSize?.(size);
    render();
  });
  addBtn.addEventListener("click", () => onAdd());

  // Image files dragged in from elsewhere are added to the project.
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  el.addEventListener("dragover", (e) => {
    if (!root || !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    el.classList.add("is-drop-target");
  });
  el.addEventListener("dragleave", (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove("is-drop-target");
  });
  el.addEventListener("drop", (e) => {
    el.classList.remove("is-drop-target");
    if (!root || !hasFiles(e)) return;
    e.preventDefault();
    onImport([...e.dataTransfer.files]);
  });

  render();

  return {
    /** Brings up the image at `path`, and selects it. */
    show(path) {
      if (query) {
        query = filter.value = "";
        render();
      }
      const found = [...list.querySelectorAll(".asset")].find((el) => el.dataset.path === path);
      found?.scrollIntoView({ block: "nearest" });
      found?.focus();
    },

    /** Shows the image files among `files` (from `list_project_files`) under `projectRoot`. */
    setFiles(files, projectRoot) {
      root = projectRoot;
      assets = root
        ? files
            .filter((f) => !f.is_dir && IMAGE_FILE.test(f.name))
            .map((f) => {
              const rel = f.rel_path.replace(/\\/g, "/");
              const slash = rel.lastIndexOf("/");
              return {
                path: f.path,
                rel,
                name: f.name,
                dir: slash < 0 ? "" : rel.slice(0, slash),
                modified: f.modified ?? 0,
              };
            })
            .sort((a, b) => a.dir.localeCompare(b.dir) || a.name.localeCompare(b.name))
        : [];
      render();
    },
    /** Marks the images the document uses (paths). */
    setUsed(paths) {
      used = paths;
      for (const t of list.querySelectorAll(".asset")) {
        t.classList.toggle("is-used", used.has(t.dataset.path));
      }
    },
    /** The images in the panel. */
    get assets() {
      return assets;
    },
    asset,
    /** Briefly marks an image's tile (after adding it, say). */
    highlight(path) {
      const t = [...list.querySelectorAll(".asset")].find((x) => x.dataset.path === path);
      if (!t) return;
      t.scrollIntoView({ block: "nearest" });
      t.classList.remove("is-new");
      void t.offsetWidth;
      t.classList.add("is-new");
    },
  };
}
