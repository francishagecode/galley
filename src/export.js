// Exporting the document: the panel with its choices, doing the last export
// again, and what's offered for the files it wrote.

import { invoke, reveal, save } from "./platform.js";

const STORAGE_KEY = "galley.export.v1";

const FORMATS = {
  pdf: { ext: "pdf", label: "PDF", standards: true, pages: true },
  png: { ext: "png", label: "PNG", perPage: true, resolution: true, pages: true },
  svg: { ext: "svg", label: "SVG", perPage: true, pages: true },
  html: { ext: "html", label: "HTML" },
  // A folder: the documents and assets the project declares with `document`
  // and `asset`.
  bundle: { ext: "", label: "Bundle", standards: true, resolution: true },
};

const DEFAULTS = {
  format: "pdf",
  ppi: 144,
  pdfStandard: "",
  pages: "", // like "1-3, 5, 8-"; all when it's empty
  open: false, // the file, once it's written
  onSave: false, // export again whenever the user saves
};

const pick = (from) =>
  Object.fromEntries(
    Object.keys(DEFAULTS)
      .filter((key) => typeof from?.[key] === typeof DEFAULTS[key])
      .map((key) => [key, from[key]]),
  );

/** What the engine is asked for: `options`, without those the format doesn't have. */
export function exportRequest(options, path) {
  const format = FORMATS[options.format];
  return {
    entry: options.source ?? null,
    format: options.format,
    path,
    ppi: format.resolution ? options.ppi : null,
    pdfStandards: format.standards && options.pdfStandard ? options.pdfStandard.split(",") : [],
    pages: format.pages && options.pages.trim() ? options.pages.trim() : null,
  };
}

/**
 * What the panel says about `options` for a document of `count` pages (0 when
 * it isn't known).
 */
export function exportNote(options, count) {
  const format = FORMATS[options.format];
  if (format.pages && options.pages.trim()) {
    if (options.format === "pdf") return "A part of the document can't be a tagged PDF.";
    return "Files are numbered as the pages are.";
  }
  if (format.perPage && count > 1) {
    const example = "1".padStart(String(count).length, "0");
    return `${count} pages — files will be numbered (e.g. name-${example}.${format.ext}).`;
  }
  if (options.format === "html") {
    return "Recompiles in HTML mode — paged-only syntax (e.g. #pagebreak) may not work.";
  }
  if (options.format === "bundle") {
    return "Writes each #document(…) and #asset(…) the project declares into a new folder.";
  }
  return "";
}

const fileName = (path) => path.split(/[\\/]/).pop();

/**
 * `popover(options)` makes the panel's (see main.js), `pageCount()` is of the
 * document showing, and `source()` the file it's from. `ready()` resolves once
 * the engine has what's been typed; if there's an error in that, `isBehind()`
 * says the document is an older one. `session()` changes with the project.
 * `status(text, { working })` and `failed(message)` say how it goes, and
 * `changed()` that `last` did.
 */
export function createExport({
  popover,
  pageCount,
  source,
  session,
  ready,
  isBehind,
  status,
  failed,
  changed,
}) {
  const $ = (id) => document.getElementById(`export-${id}`);
  const fields = {
    format: $("format"),
    ppi: $("ppi"),
    pdfStandard: $("pdf-standard"),
    pages: $("pages"),
    open: $("open"),
    onSave: $("on-save"),
  };
  const options = { ...DEFAULTS, ...stored() };
  // The open project's last export, to do it again: `{ path, source, …options }`,
  // the file written and the one it was made from.
  let last = null;
  let written = null; // the file to open, from an export made since it was opened
  let running = null;
  let printing = false;
  // While the panel is about one page, what was chosen before that.
  let before = null;

  function stored() {
    try {
      const { pages: _, onSave: __, ...rest } = pick(JSON.parse(localStorage.getItem(STORAGE_KEY)));
      return FORMATS[rest.format ?? "pdf"] ? rest : {};
    } catch {
      return {};
    }
  }

  function store() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
    } catch {}
  }

  function reflect() {
    const format = FORMATS[options.format];
    for (const [key, el] of Object.entries(fields)) {
      if (el.type === "checkbox") el.checked = options[key];
      else if (document.activeElement !== el || el.value !== options[key]) el.value = options[key];
    }
    if (fields.pdfStandard.value !== options.pdfStandard) fields.pdfStandard.value = "";
    $("ppi-val").textContent = `${options.ppi} dpi`;
    $("ppi-row").hidden = !format.resolution;
    $("pdf-row").hidden = !format.standards;
    $("pages-row").hidden = !format.pages;
    $("note").textContent = exportNote(options, pageCount());
    $("last").hidden = !last;
    if (last) {
      $("last-name").textContent = fileName(last.path);
      $("last-name").title = last.path;
      $("last-open").hidden = $("last-reveal").hidden = !written;
    }
  }

  for (const [key, el] of Object.entries(fields)) {
    el.addEventListener("input", () => {
      options[key] =
        el.type === "checkbox" ? el.checked : key === "ppi" ? Number(el.value) : el.value;
      // Whether to do it again when saving is about the export made already.
      if (key === "onSave" && last) {
        last = { ...last, onSave: options.onSave };
        changed();
      }
      store();
      reflect();
    });
  }
  fields.pages.addEventListener("keydown", (e) => {
    if (e.key === "Enter") chooseAndExport();
  });

  const toggle = popover({
    onOpen: reflect,
    onClose() {
      Object.assign(options, before);
      before = null;
    },
  });

  // What the preview shows: the main file of a project.
  function defaultPath() {
    const { ext } = FORMATS[options.format];
    const from = source();
    return `${from ? from.replace(/\.typ$/i, "") : "untitled"}${ext && `.${ext}`}`;
  }

  async function chooseAndExport() {
    const { ext, label } = FORMATS[options.format];
    const from = source();
    const isSame = last?.format === options.format && isOf(last, from);
    const path = await save({
      // In the same place as last time, if that was the same kind of file.
      defaultPath: forPage(isSame ? last.path : defaultPath()),
      filters: ext ? [{ name: label, extensions: [ext] }] : [],
    }).catch((e) => failed(`Export failed: ${e}`));
    if (!path) return;
    const chosen = { ...options, path, source: from };
    const once = before !== null;
    toggle(false);
    await run(chosen, { once });
  }

  /** `path` with the number of the page in it, if it's about one. */
  const forPage = (path) =>
    before ? path.replace(/(\.[^./\\]+)?$/, `-${options.pages.trim()}$1`) : path;

  /** Whether an export was made of the file `path`; older ones don't say. */
  const isOf = (exported, path) => exported.source === undefined || exported.source === path;

  /** `quiet` doesn't open it, and `once` isn't what's done again later. */
  async function run(next, { quiet = false, once = false } = {}) {
    const started = session();
    // One at a time, and the last one asked for is the one that counts.
    while (running) await running;
    let finish;
    running = new Promise((resolve) => (finish = resolve));
    const { label } = FORMATS[next.format];
    status(`Exporting ${label}…`, { working: true });
    try {
      await ready();
      // Another project is open by now: this one's document is gone.
      if (started !== session()) return status(`${fileName(next.path)} wasn't exported`);
      const old = isBehind() && FORMATS[next.format].pages && isOf(next, source());
      const { files } = await invoke("export_document", exportRequest(next, next.path));
      const more = files.length > 1 ? `${files.length} files (${fileName(files[0])} …)` : null;
      const what = more ?? fileName(files[0] ?? next.path);
      status(old ? `Exported ${what} as it was before the error` : `Exported ${what}`);
      if (started !== session()) return;
      if (!once) {
        last = next;
        written = files[0] ?? null;
        changed();
      }
      if (next.open && !quiet && files[0]) await openFile(next.format, files[0]);
    } catch (e) {
      failed(`Export failed: ${e.message ?? e}`);
    } finally {
      running = null;
      finish();
    }
  }

  /** Prints the document, with the system's dialog. */
  async function print() {
    if (printing) return; // the dialog is there already
    printing = true;
    const started = session();
    status("Printing…", { working: true });
    try {
      await ready();
      if (started !== session()) return status("Nothing was printed");
      const old = isBehind();
      const from = source();
      const { printed, problem, file } = await invoke("print_document", {
        name: from ? fileName(from).replace(/\.typ$/i, "") : "untitled",
        request: exportRequest({ ...DEFAULTS, format: "pdf", source: from }, null),
      });
      if (problem) {
        // It can be printed from whatever shows PDFs here.
        await openFile("pdf", file);
        return status(`Printing didn't work (${problem}), so it's open as a PDF`);
      }
      if (!printed) return status("Nothing was printed");
      const what = from ? fileName(from) : "The document";
      status(old ? `Printing ${what} as it was before the error` : "Sent to the printer");
    } catch (e) {
      failed(`Printing failed: ${e.message ?? e}`);
    } finally {
      printing = false;
    }
  }

  // A bundle is a folder of files, which can be anything.
  const openFile = (format, path) =>
    format === "bundle"
      ? reveal(path)
      : invoke("open_exported", { path }).catch((e) =>
          failed(`Couldn't open ${fileName(path)}: ${e.message ?? e}`),
        );

  /** Does the project's last export over; the first time, asks for one. */
  function again() {
    if (last) run(last);
    else toggle(true);
  }

  $("go").addEventListener("click", chooseAndExport);
  $("print").addEventListener("click", () => {
    toggle(false);
    print();
  });
  $("again").addEventListener("click", () => {
    toggle(false);
    // With what's chosen in the panel now, if it's still the same kind of file.
    const { path, source: from } = last;
    run(options.format === last.format ? { ...options, path, source: from } : last);
  });
  $("last-open").addEventListener("click", () => openFile(last.format, written));
  $("last-reveal").addEventListener("click", () => reveal(written));

  return {
    toggle,
    again,
    print,
    /** Asks for an export of one page, which leaves the choices for the others alone. */
    page(number) {
      before ??= { format: options.format, pages: options.pages };
      if (!FORMATS[options.format].pages) options.format = DEFAULTS.format;
      options.pages = String(number);
      toggle(true);
    },
    /** The user saved: exports again, if that's wanted. */
    saved() {
      if (last?.onSave && isOf(last, source())) return run(last, { quiet: true });
    },
    get last() {
      return last;
    },
    /** A project was opened, with the export it did last (or null). */
    restore(exported) {
      const usable = typeof exported?.path === "string" && FORMATS[exported.format];
      const { path, source: from } = exported ?? {};
      last = usable ? { ...DEFAULTS, ...pick(exported), path, source: from } : null;
      written = null;
      Object.assign(options, { pages: "", onSave: false }, last && pick(last));
    },
  };
}
