// The "+" sheet: everything that's more than text, with no syntax to remember.
import { h } from "../dom.js";
import { callAround } from "./code.js";
import { contextAt } from "./context.js";
import * as edits from "./edits.js";
import { icon } from "./icons.js";
import { KEEP_CLOSED, openSheet, toast } from "./sheet.js";
import { openTable } from "./table.js";

const escape = (text) => text.replace(/[\\"]/g, "\\$&");
const markup = (text) => text.replace(/[\\#$*_`<>@[\]]/g, "\\$&");

/** `name`, or `name-2`…, whichever isn't a label in the project yet. */
async function freeLabel(refs, name) {
  const taken = new Set((await refs.all()).map((ref) => ref.name));
  for (let i = 1; ; i++) {
    const label = i === 1 ? name : `${name}-${i}`;
    if (!taken.has(label)) return label;
  }
}

/** "Trip to the sea" → "trip-to-the-sea". */
export function slug(text) {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");
}

export function createInsert({ workspace, refs, haptic, symbols }) {
  const { view } = workspace;
  const { phone } = window.galley;
  const dispatch = (spec) => spec && view.dispatch(spec);
  const block = (text) => dispatch(edits.insertBlock(view.state, text));
  const type = (text) => dispatch(edits.typeText(view.state, text));

  /** Adds pictures to the project, and asks how they should look. */
  async function addPictures(picking) {
    const files = (await picking)?.filter?.(Boolean) ?? [];
    if (!files.length) return;
    const paths = await workspace.addImagePaths(files);
    if (paths.length) placePictures(paths);
  }

  function placePictures(paths) {
    let style = "figure";
    let width = 80;
    const caption = h("input", {
      type: "text",
      class: "sheet-input",
      placeholder: paths.length > 1 ? "Caption (the same for each)" : "Caption",
      "aria-label": "Caption",
      autocapitalize: "sentences",
      enterkeyhint: "done",
    });
    const slider = h("input", { type: "range", min: 20, max: 100, step: 5, value: width });
    slider.setAttribute("aria-label", "Width");
    const shown = h("output", {}, `${width}%`);
    slider.addEventListener("input", () => {
      width = +slider.value;
      shown.textContent = `${width}%`;
      art.style.setProperty("--width", `${width}%`);
    });
    const art = h("div", { class: "picture-art" });
    art.style.setProperty("--width", `${width}%`);
    const { pictures } = window.galley;
    for (const path of paths.slice(0, 4)) {
      art.append(h("img", { src: pictures.asset(path, 480, 0), alt: "" }));
    }
    const styles = {
      figure: "Figure",
      inline: "Just the picture",
      page: "Whole page",
    };
    const seg = h("div", {
      class: "pick-one",
      role: "radiogroup",
      "aria-label": "How it's placed",
    });
    for (const [id, label] of Object.entries(styles)) {
      seg.append(
        h("button", { type: "button", role: "radio", "data-id": id, on: { click: () => set(id) } }, label), // prettier-ignore
      );
    }
    const widthRow = h("label", { class: "range-row" }, h("span", {}, "Width"), slider, shown);
    function set(id) {
      style = id;
      for (const b of seg.children) b.setAttribute("aria-checked", String(b.dataset.id === id));
      caption.hidden = id !== "figure";
      widthRow.hidden = id === "page";
      art.classList.toggle("is-page", id === "page");
    }
    set(style);
    const form = h(
      "form",
      { class: "picture-form" },
      art,
      seg,
      caption,
      widthRow,
      h("button", { type: "submit", class: "primary-btn wide" }, "Insert"),
    );
    const sheet = openSheet({
      title: paths.length > 1 ? `${paths.length} pictures` : "Picture",
      body: [form],
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = caption.value.trim();
      sheet.close();
      const { text: source } = workspace.blockFor(paths, style, { pct: width });
      if (style !== "figure") return block(source);
      const label = text && paths.length === 1 ? await freeLabel(refs, `fig-${slug(text)}`) : "";
      // With no caption yet, that's what's selected, to type it in place.
      const captioned = text
        ? source.replaceAll("caption: [Caption]", `caption: [${markup(text)}]`)
        : source.replace("caption: [Caption]", "caption: [|Caption|]");
      block(captioned + (label ? ` <${label}>` : ""));
    });
  }

  /** A link: with the address from the clipboard, when there's one. */
  async function addLink() {
    const { main } = view.state.selection;
    const selected = view.state.sliceDoc(main.from, main.to);
    const copied = ((await phone.clipboard().catch(() => "")) ?? "").trim();
    const isUrl = (text) => /^(https?:\/\/|mailto:)\S+$/i.test(text);
    const url = h("input", {
      type: "url",
      class: "sheet-input",
      placeholder: "https://",
      "aria-label": "Address",
      value: isUrl(selected) ? selected : isUrl(copied) ? copied : "",
      enterkeyhint: "next",
      autocapitalize: "off",
    });
    const text = h("input", {
      type: "text",
      class: "sheet-input",
      placeholder: "Text (the address, if there's none)",
      "aria-label": "Text",
      value: isUrl(selected) ? "" : selected,
      enterkeyhint: "done",
    });
    const form = h(
      "form",
      {},
      url,
      text,
      h("button", { type: "submit", class: "primary-btn wide" }, "Insert"),
    );
    const sheet = openSheet({ title: "Link", className: "is-prompt", body: [form] });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      let address = url.value.trim();
      if (!address) return url.focus();
      if (!/^[a-z][a-z0-9+.-]*:/i.test(address)) address = `https://${address}`;
      sheet.close();
      // What was selected is markup already.
      const shown = text.value === selected ? selected : markup(text.value.trim());
      type(`#link("${escape(address)}")${shown ? `[${shown}]` : ""}`);
    });
    (url.value ? text : url).focus();
    phone.keyboard(true);
  }

  async function addReference() {
    const found = await refs.all();
    if (!found.length) {
      toast("Nothing to refer to yet. Give a heading or figure a label first.");
      return;
    }
    const list = h("div", { class: "sheet-group" });
    for (const ref of found) {
      list.append(
        h(
          "button",
          {
            type: "button",
            class: "sheet-row",
            on: {
              click() {
                sheet.close();
                type(`@${ref.name}`);
              },
            },
          },
          h("span", { class: "sheet-row-text" }, h("b", {}, ref.detail || ref.name), h("small", {}, `${ref.kind} · ${ref.name}`)), // prettier-ignore
        ),
      );
    }
    const sheet = openSheet({ title: "Refer to", className: "is-tall", body: [list] });
  }

  /** Gives the heading, figure or equation the cursor is in a label, made from its text. */
  async function addLabel() {
    const { state } = view;
    const text = state.doc.toString();
    const { head } = state.selection.main;
    const line = state.doc.lineAt(head);
    const heading = /^\s*=+\s+(.+?)\s*$/.exec(line.text)?.[1];
    const figure = callAround(text, "figure", head);
    let at = line.to;
    let name = "label";
    if (heading) name = `sec-${slug(heading)}`;
    else if (figure) {
      at = figure.to;
      const caption = /caption:\s*\[([^\]]*)\]/.exec(text.slice(figure.from, figure.to))?.[1];
      name = `${/table\(/.test(text.slice(figure.from, figure.to)) ? "tab" : "fig"}-${slug(caption ?? "") || "1"}`;
    } else if (/\$\s*$/.test(line.text)) name = "eq-1";
    if (/^\s*<[^>]+>/.test(text.slice(at)) || /<[^>]+>\s*$/.test(text.slice(line.from, at))) {
      toast("It has a label already.");
      return;
    }
    const label = await freeLabel(refs, name.replace(/-$/, ""));
    view.dispatch({ changes: { from: at, insert: ` <${label}>` }, userEvent: "input" });
    toast(`Labelled. Refer to it with @${label}`);
  }

  const today = () =>
    new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

  const TILES = [
    { icon: "camera", label: "Photo", run: () => addPictures(phone.takePhoto().then((p) => [p])) },
    { icon: "image", label: "Picture", run: () => addPictures(phone.pickImages()) },
    { icon: "table", label: "Table", run: () => openTable(view, { haptic }) },
    { icon: "sigma", label: "Equation", run: () => block("$ | $") },
    { icon: "link", label: "Link", run: addLink },
    { icon: "footnote", label: "Footnote", run: () => type("#footnote[|]") },
    { icon: "at", label: "Reference", run: addReference },
    { icon: "tag", label: "Label", run: addLabel },
    { icon: "quote", label: "Quote", run: () => block("#quote(block: true)[|]") },
    { icon: "codeblock", label: "Code", run: () => block("```\n|\n```") },
    { icon: "pagebreak", label: "Page break", run: () => block("#pagebreak()") },
    { icon: "date", label: "Today", run: () => type(today()) },
    { icon: "outline", label: "Contents", run: () => block("#outline()") },
    { icon: "type", label: "Symbol", run: () => symbols() },
    { icon: "comment", label: "Note to self", run: () => block("// |") },
    { icon: "history", label: "Bibliography", run: addBibliography },
  ];

  /** Uses the bibliography the project has, or starts one. */
  async function addBibliography() {
    const { project } = workspace;
    const has = project.files.find((f) => !f.is_dir && /\.(bib|ya?ml)$/i.test(f.name));
    if (!has) {
      await phone.writeFile(
        `${project.root}/refs.bib`,
        "@book{example,\n  title = {A Book},\n  author = {Author, An},\n  year = {2020},\n}\n",
      );
      await workspace.refreshProjectFiles();
    }
    const name = has?.rel_path ?? "refs.bib";
    block(`#bibliography("${escape(`/${name}`)}")`);
    if (!has) toast("refs.bib is new. Sources go in it, in BibTeX.");
  }

  function open() {
    const { mode } = contextAt(view.state);
    const math = mode === "math";
    const tiles = math ? TILES.filter((t) => ["Symbol", "Note to self"].includes(t.label)) : TILES;
    if (math) return symbols();
    const sheet = openSheet({
      title: "Insert",
      body: [
        h(
          "div",
          { class: "tiles" },
          ...tiles.map((tile) =>
            h(
              "button",
              {
                type: "button",
                class: "tile",
                on: {
                  click() {
                    haptic();
                    sheet.close();
                    tile.run();
                  },
                },
              },
              icon(tile.icon),
              h("span", {}, tile.label),
            ),
          ),
        ),
      ],
    });
  }

  return { open, addLink, addPictures, placePictures, addLabel, KEEP_CLOSED };
}
