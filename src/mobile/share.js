// Getting a document out of the phone: to another app, a file, a printer.
import { invoke } from "../platform.js";
import { h } from "../dom.js";
import { actionSheet, openSheet, toast } from "./sheet.js";
import { proseOf } from "./stats.js";

const STANDARDS = {
  "": "Plain",
  "a-2b": "PDF/A-2b, for archives",
  "a-3b": "PDF/A-3b, with attachments",
  "ua-1": "PDF/UA-1, accessible",
};

export function createShare({ workspace, projectTitle }) {
  const { phone } = window.galley;
  const { project } = workspace;
  const stem = (path) =>
    path
      .split("/")
      .pop()
      .replace(/\.typ$/i, "");

  /** What the document is called: like its project, for the main file. */
  function name() {
    const path = workspace.previewedPath ?? workspace.activePath;
    if (project.kind === "folder" && (!path || path === project.entry)) {
      return projectTitle();
    }
    return path ? stem(path) : "Document";
  }

  /** `name` as a file's. */
  const plain = (name) => name.replace(/[/\\:*?"<>|]/g, " ").trim();

  /** Compiles what's in the editor into files in a folder to share from. */
  async function make(format, { ppi = null, pdfStandards = [] } = {}) {
    if (!(await workspace.engineReady())) return null;
    const dir = await phone.outbox();
    const ext = format;
    const { files } = await invoke("export_document", {
      format,
      path: `${dir}/${plain(name())}.${ext}`,
      ppi,
      pdfStandards,
    });
    return files;
  }

  /** Makes files and does something with them, saying what went wrong if it does. */
  async function send(format, options, use) {
    toast("Getting it ready…");
    try {
      const files = await make(format, options);
      if (!files) return;
      toast("");
      await use(files);
    } catch (e) {
      toast(`That didn't work: ${e.message ?? e}`);
    }
  }

  const share = (files) => phone.share(files, name());
  const saveCopies = async (files) => {
    for (const file of files) if (!(await phone.saveCopy(file))) return;
    toast(files.length > 1 ? `Saved ${files.length} files` : "Saved");
  };

  async function shareSource() {
    await workspace.saveAll();
    const single = project.files.filter((f) => !f.is_dir).length === 1;
    if (single) return share([workspace.activePath]);
    const to = `${await phone.outbox()}/${plain(projectTitle())}.zip`;
    await phone.zip(project.root, to);
    return share([to]);
  }

  async function copyText() {
    const { main } = workspace.view.state.selection;
    const source = main.empty
      ? workspace.view.state.doc.toString()
      : workspace.view.state.sliceDoc(main.from, main.to);
    const text = proseOf(source.replace(/\$([^$]*)\$/g, (_, math) => math))
      .replace(/^=+\s*/gm, "")
      .replace(/(^|[^\\])[*_]/g, "$1")
      .replace(/\\([\\#$*_`<>@[\]])/g, "$1")
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    await navigator.clipboard.writeText(text);
    toast("Copied");
  }

  function more() {
    let standard = "";
    let ppi = 200;
    const select = h("select", { "aria-label": "Kind of PDF" });
    for (const [value, label] of Object.entries(STANDARDS)) select.add(new Option(label, value));
    select.addEventListener("change", () => (standard = select.value));
    const size = h("select", { "aria-label": "Size of the pictures" });
    for (const [value, label] of [[120, "Small"], [200, "Medium"], [300, "Large, for print"]]) size.add(new Option(label, value)); // prettier-ignore
    size.value = ppi;
    size.addEventListener("change", () => (ppi = +size.value));
    const pdf = () => ({ pdfStandards: standard ? standard.split(",") : [] });
    const button = (label, run, primary) =>
      h(
        "button",
        {
          type: "button",
          class: primary ? "primary-btn" : "ghost-btn",
          on: { click: () => (sheet.close(), run()) },
        },
        label,
      );
    const row = (title, detail, control, ...buttons) =>
      h(
        "div",
        { class: "format-row" },
        h("div", { class: "sheet-row-text" }, h("b", {}, title), h("small", {}, detail)),
        control,
        h("div", { class: "format-actions" }, ...buttons),
      );
    const both = (format, options) => [
      button("Save", () => send(format, options(), saveCopies)),
      button("Share", () => send(format, options(), share), true),
    ];
    const sheet = openSheet({
      title: "Other formats",
      body: [
        row("PDF", "With a standard, for archives or accessibility", select, ...both("pdf", pdf)),
        row("Pictures", "One PNG for each page", size, ...both("png", () => ({ ppi }))),
        row("SVG", "One for each page, sharp at any size", null, ...both("svg", () => ({}))),
        row("Web page", "HTML. What only works on pages is left out", null, ...both("html", () => ({}))), // prettier-ignore
      ],
    });
  }

  function open() {
    const many = project.files.filter((f) => !f.is_dir).length > 1;
    actionSheet({
      title: name(),
      items: [
        {
          icon: "share",
          label: "Share PDF",
          detail: "With another app or someone",
          action: () => send("pdf", {}, share),
        },
        { icon: "download", label: "Save PDF", action: () => send("pdf", {}, saveCopies) },
        {
          icon: "print",
          label: "Print",
          action: () => send("pdf", {}, ([file]) => phone.print(file, name())),
        },
        "-",
        { icon: "copy", label: "Copy the text", detail: "Without the markup", action: copyText },
        {
          icon: many ? "zip" : "files",
          label: many ? "Share the project" : "Share the Typst file",
          detail: many ? "Its files, as a ZIP archive" : undefined,
          action: () => shareSource().catch((e) => toast(String(e.message ?? e))),
        },
        { icon: "more", label: "Other formats…", action: more },
      ],
    });
  }

  return { open, name };
}
