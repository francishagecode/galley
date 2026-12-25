// Quick notes: a thought written down in a second, from the home screen, the quick
// settings or another app. They're a project like any other, called Notes, with the
// newest on top; or go in the document that's open.
import { ask } from "../platform.js";
import { h } from "../dom.js";
import { fromMarkdown, looksLikeMarkdown } from "../markdown.js";
import { insertBlock } from "./edits.js";
import { icon } from "./icons.js";
import { KEEP_CLOSED, openSheet, toast } from "./sheet.js";

const DRAFT_KEY = "galley.note.v1";
const START = `// Your quick notes. The newest go on top.
#set page(width: 14cm, height: auto, margin: 1.4cm)
#set text(size: 11pt)

= Notes
`;

/**
 * `text` as it was typed, made safe to compile: marks that open something and don't
 * close it are escaped, and so are hashtags and @names, but not calls and math.
 * Markdown becomes Typst, under the note's own heading.
 */
export function tidyNote(text) {
  if (looksLikeMarkdown(text)) return fromMarkdown(text, { under: 2 });
  const urls = [];
  const paragraphs = text
    .replace(/https?:\/\/\S+/g, (url) => `\u0000${urls.push(url) - 1}\u0000`)
    .split(/\n{2,}/);
  const tidy = paragraphs.map((paragraph) => {
    let out = paragraph;
    // Not `#emph[…]`, but `#idea` and "we're #1".
    out = out.replace(/(^|[^\\])#(?![\p{L}_][\p{L}\p{N}_.-]*[([]|(?:let|set|show|import|include|pagebreak)\b)/gu, "$1\\#"); // prettier-ignore
    out = out.replace(/(^|[^\\])@/g, "$1\\@");
    for (const mark of ["$", "*", "_", "`"]) {
      const inside = new RegExp(`[\\p{L}\\p{N}]_[\\p{L}\\p{N}]`, "gu");
      const counted = mark === "_" ? out.replace(inside, "") : out;
      const count = counted.replaceAll(`\\${mark}`, "").split(mark).length - 1;
      if (count % 2) out = out.replaceAll(new RegExp(`(^|[^\\\\])\\${mark}`, "g"), `$1\\${mark}`);
    }
    if (out.split("[").length !== out.split("]").length) out = out.replace(/([[\]])/g, "\\$1");
    return out.replace(/\/\//g, "\\/\\/").replace(/\/\*/g, "\\/*");
  });
  return tidy.join("\n\n").replace(/\u0000(\d+)\u0000/g, (_, i) => urls[i]); // eslint-disable-line no-control-regex
}

/** Puts a note in the text of the Notes file: above the newest one. */
export function addNote(source, title, text) {
  const note = `== ${title}\n${text.trim()}\n`;
  const first = /^== /m.exec(source);
  if (first) return `${source.slice(0, first.index)}${note}\n${source.slice(first.index)}`;
  return `${source.replace(/\n*$/, "\n\n")}${note}`;
}

const noteTitle = (date = new Date()) =>
  `${date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "long", year: "numeric" })}, ${date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`; // prettier-ignore

export function createNotes({ workspace, insert }) {
  const { phone, invoke } = window.galley;
  const { view, project } = workspace;
  const root = `${phone.projectsDir}/Notes`;
  const file = `${root}/main.typ`;

  /** Copies pictures into Notes; resolves to the markup that shows them. */
  async function pictures(files) {
    if (!files.length) return "";
    const added = await invoke("import_assets", { root, folder: "images", paths: files });
    return added
      .map(
        (path) => `#image("${path.slice(root.length + 1).replace(/["\\]/g, "\\$&")}", width: 100%)`,
      ) // prettier-ignore
      .join("\n\n");
  }

  async function save(text, files = []) {
    const isOpen = project.root === root;
    let source = isOpen ? workspace.textOf(file) : undefined;
    source ??= await phone.readFile(file).catch(() => null);
    if (source === null) {
      await phone.makeDir(root);
      source = START;
    }
    const body = [tidyNote(text), await pictures(files)].filter((s) => s.trim()).join("\n\n");
    const next = addNote(source, noteTitle(), body);
    if (isOpen && workspace.activePath === file) {
      const at = /^== /m.exec(source)?.index ?? source.length;
      view.dispatch({ changes: { from: 0, to: source.length, insert: next }, selection: { anchor: at }, scrollIntoView: true, userEvent: "input.note" }); // prettier-ignore
      await workspace.saveAll();
    } else await phone.writeFile(file, next);
    if (isOpen) await workspace.refreshProjectFiles();
  }

  /** At the cursor of the document that's open. */
  async function putInDocument(text, files = []) {
    if (text.trim()) view.dispatch(insertBlock(view.state, tidyNote(text.trim())));
    if (files.length) {
      const paths = await workspace.addImagePaths(files);
      if (paths.length) insert.placePictures(paths);
    }
  }

  const openNotes = () => workspace.openFolderProject(root, file);

  /** The sheet to write one in; `text` and `files` are what another app sent. */
  function write({ text = "", files = [] } = {}) {
    let draft = "";
    try {
      draft = localStorage.getItem(DRAFT_KEY) ?? "";
    } catch {}
    const shared = Boolean(text || files.length);
    let attached = [...files];
    const area = h("textarea", {
      class: "note-text",
      rows: 5,
      placeholder: "What's on your mind?",
      "aria-label": "Note",
      autocapitalize: "sentences",
      value: shared ? text : draft,
    });
    const keep = () => {
      if (shared) return;
      try {
        localStorage.setItem(DRAFT_KEY, area.value);
      } catch {}
    };
    const strip = h("div", { class: "note-pictures" });
    const showFiles = () => {
      strip.hidden = !attached.length;
      strip.replaceChildren(
        ...attached.map((path, i) =>
          h(
            "button",
            {
              type: "button",
              "aria-label": "Take the picture out",
              on: { click: () => ((attached = attached.filter((_, j) => j !== i)), showFiles()) },
            },
            icon("image"),
            h("span", {}, path.split("/").pop()),
            icon("close"),
          ),
        ),
      );
      reflect();
    };
    const send = h("button", { type: "submit", class: "primary-btn note-send", "aria-label": "Save the note" }, icon("send")); // prettier-ignore
    const photo = h("button", { type: "button", class: "icon-btn", "aria-label": "Take a photo", on: { click: async () => { const path = await phone.takePhoto(); if (path) { attached.push(path); showFiles(); } } } }, icon("camera")); // prettier-ignore
    const picture = h("button", { type: "button", class: "icon-btn", "aria-label": "Add a picture", on: { click: async () => { attached.push(...(await phone.pickImages())); showFiles(); } } }, icon("image")); // prettier-ignore

    // Into Notes, or the document underneath.
    const open = project.kind === "folder" && project.root !== root;
    let where = "notes";
    const target = h("div", {
      class: "pick-one",
      role: "radiogroup",
      "aria-label": "Where it goes",
    });
    if (open) {
      const name = project.root.split("/").pop();
      for (const [id, label] of [
        ["notes", "Notes"],
        ["document", name],
      ]) {
        // prettier-ignore
        target.append(
          h("button", { type: "button", role: "radio", "data-id": id, on: { click: () => ((where = id), reflect()) } }, label), // prettier-ignore
        );
      }
    }
    function reflect() {
      send.disabled = !area.value.trim() && !attached.length;
      for (const b of target.children) b.setAttribute("aria-checked", String(b.dataset.id === where)); // prettier-ignore
    }
    area.addEventListener("input", () => (keep(), reflect()));
    const form = h(
      "form",
      { class: "note-form" },
      area,
      strip,
      open && target,
      h("div", { class: "note-actions" }, photo, picture, h("span", { class: "spacer" }), send),
    );
    const sheet = openSheet({ label: "Quick note", className: "is-prompt is-note", body: [form] });
    showFiles();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      send.disabled = true;
      try {
        if (where === "document") await putInDocument(area.value, attached);
        else await save(area.value, attached);
      } catch (error) {
        send.disabled = false;
        ask({ type: "warning", message: "The note couldn't be saved.", detail: String(error.message ?? error), buttons: ["OK"] }); // prettier-ignore
        return;
      }
      if (!shared) {
        area.value = "";
        keep();
      }
      sheet.close(KEEP_CLOSED);
      if (where === "document") toast("Added to the document");
      else
        toast("Saved to Notes", project.root === root ? null : { label: "Open", run: openNotes });
      window.dispatchEvent(new Event("galley:projects"));
    });
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    phone.keyboard(true);
  }

  return { write, open: openNotes, root };
}
