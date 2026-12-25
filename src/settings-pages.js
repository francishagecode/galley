// The settings pages that are lists to edit rather than rows of settings: the
// user's snippets, and what the open project asks Typst for.
//
// Each `build…` returns `{ el, reflect, leave }`: `reflect` shows things as they
// are now, and `leave` is called when the page goes away.

import { h, iconButton } from "./dom.js";
import { fillLanguages } from "./languages.js";
import { isSnippetName } from "./snippets.js";

const section = (title, note, ...children) =>
  h(
    "section",
    { class: "settings-section" },
    h("h2", {}, title),
    note && h("p", { class: "settings-lead" }, note),
    h("div", { class: "settings-group" }, ...children),
  );

const removeButton = (label, onClick) => iconButton("close", label, onClick);

/**
 * `settings.snippets` (`{ name, text }`), which `changed()` says has changed.
 */
export function buildSnippets({ settings, changed }) {
  const list = h("div", { class: "settings-snippets" });
  const add = h(
    "button",
    { type: "button", class: "btn-outline sm", on: { click: addOne } },
    "Add snippet",
  );
  const el = section(
    "Snippets",
    "Type a snippet's name in the editor and press Enter to put in its text. ${…} marks a place to fill in, which Tab goes on to. With Insert Snippet, what's selected goes to ${selection}.",
    list,
    h("div", { class: "settings-row is-compact" }, h("span"), add),
  );

  function edit(index, key, value) {
    settings.snippets = settings.snippets.map((it, i) =>
      i === index ? { ...it, [key]: value } : it,
    );
    changed();
  }

  function problem({ name }, index) {
    if (!name) return "Give it a name to type.";
    if (!isSnippetName(name)) return "A name is one word: letters, numbers, - and _.";
    const first = settings.snippets.findIndex((it) => it.name === name);
    return first < index ? "Another one has this name." : "";
  }

  function row(snippet, index) {
    const note = h("small", { class: "settings-problem" }, problem(snippet, index));
    const name = h("input", {
      type: "text",
      class: "settings-input is-name",
      value: snippet.name,
      placeholder: "name",
      spellcheck: false,
      "aria-label": "Snippet name",
      on: {
        input: () => {
          edit(index, "name", name.value.trim());
          note.textContent = problem(settings.snippets[index], index);
        },
      },
    });
    const text = h("textarea", {
      class: "settings-input is-text",
      rows: Math.min(10, Math.max(2, snippet.text.split("\n").length)),
      placeholder: "#theorem[\n  ${statement}\n]",
      spellcheck: false,
      "aria-label": "Snippet text",
      on: { input: () => edit(index, "text", text.value) },
    });
    text.value = snippet.text;
    const remove = removeButton(`Remove ${snippet.name || "the snippet"}`, () => {
      settings.snippets = settings.snippets.filter((_, i) => i !== index);
      changed();
      reflect();
      add.focus();
    });
    return h("div", { class: "settings-snippet" }, h("div", {}, name, note), text, remove);
  }

  function addOne() {
    settings.snippets = [...settings.snippets, { name: "", text: "" }];
    changed();
    reflect();
    list.lastElementChild.querySelector("input").focus();
  }

  function reflect() {
    list.replaceChildren(...settings.snippets.map(row));
  }

  return { el, reflect, leave() {} };
}

/**
 * The open project's options: `project()` gives `{ name, options }` with
 * `inputs` (by name) and `fontFolders`, and the `goal` for its words, or null when
 * none is open. `change(options)` and `setGoal(words)` set them, and `pickFolder()`
 * asks for a folder.
 */
export function buildProject({ project, change, setGoal, setSpelling, pickFolder }) {
  const el = h("div", { class: "settings-stack" });
  // What's in the fields, which may not make inputs yet: a name can be missing.
  let inputs = [];

  const options = () => project().options;
  const save = (patch) => change({ ...options(), ...patch });

  function saveInputs() {
    save({ inputs: Object.fromEntries(inputs.filter(([name]) => name)) });
  }

  function inputRow(input, index) {
    const cell = (at, label, placeholder) => {
      const field = h("input", {
        type: "text",
        class: "settings-input",
        value: input[at],
        placeholder,
        spellcheck: false,
        "aria-label": label,
        on: {
          input: () => {
            input[at] = at === 0 ? field.value.trim() : field.value;
            saveInputs();
          },
        },
      });
      return field;
    };
    return h(
      "div",
      { class: "settings-pair" },
      cell(0, "Name", "name"),
      cell(1, "Value", "value"),
      removeButton(`Remove ${input[0] || "the input"}`, () => {
        inputs.splice(index, 1);
        saveInputs();
        draw();
      }),
    );
  }

  function goalRow() {
    const field = h("input", {
      type: "number",
      class: "settings-input is-number",
      min: 0,
      step: 100,
      value: project().goal || "",
      placeholder: "None",
      "aria-label": "Word goal",
      on: { input: () => setGoal(Math.max(0, Math.round(Number(field.value)) || 0)) },
    });
    return h("label", { class: "settings-row is-compact" }, h("span", {}, "Words to write"), field);
  }

  function spellingRows() {
    const { language, words } = project().spelling;
    const select = h("select", {
      "aria-label": "Language",
      on: { change: () => setSpelling({ language: select.value }) },
    });
    fillLanguages(select, "As in the Editor settings", language);
    const field = h("textarea", {
      class: "settings-input is-words",
      rows: 2,
      spellcheck: false,
      "aria-label": "Words of this project",
      on: { change: () => setSpelling({ words: field.value.trim() }) },
    });
    field.value = words;
    return [
      h("label", { class: "settings-row is-compact" }, h("span", {}, "Language"), select),
      h(
        "label",
        { class: "settings-row is-compact" },
        h("span", {}, "Words that are right"),
        field,
      ),
    ];
  }

  function draw() {
    const { fontFolders } = options();
    const addInput = h(
      "button",
      {
        type: "button",
        class: "btn-outline sm",
        on: {
          click: () => {
            inputs.push(["", ""]);
            draw();
            [...el.querySelectorAll(".settings-pair input:first-child")].at(-1).focus();
          },
        },
      },
      "Add input",
    );
    const addFolder = h(
      "button",
      {
        type: "button",
        class: "btn-outline sm",
        on: {
          click: async () => {
            const folder = await pickFolder();
            if (!folder || !project() || options().fontFolders.includes(folder)) return;
            save({ fontFolders: [...options().fontFolders, folder] });
            draw();
          },
        },
      },
      "Add folder…",
    );
    el.replaceChildren(
      section(
        "Goal",
        "How long the document should get. The line along the bottom says how far it is.",
        goalRow(),
      ),
      section(
        "Spelling",
        "Where it's another language than in the settings for the editor, or has names and terms of its own.",
        ...spellingRows(),
      ),
      section(
        "Inputs",
        "Values the document can read with sys.inputs, like the Typst command's --input. They're all text.",
        ...inputs.map(inputRow),
        h("div", { class: "settings-row is-compact" }, h("span"), addInput),
      ),
      section(
        "Fonts",
        "Fonts in the project's folder are found on their own. These folders are looked in as well.",
        ...fontFolders.map((folder) =>
          h(
            "div",
            { class: "settings-pair" },
            h("span", { class: "settings-path", title: folder }, folder),
            removeButton(`Remove ${folder}`, () => {
              save({ fontFolders: options().fontFolders.filter((it) => it !== folder) });
              draw();
            }),
          ),
        ),
        h("div", { class: "settings-row is-compact" }, h("span"), addFolder),
      ),
      h(
        "p",
        { class: "settings-note" },
        "Kept on this computer, for this project only. Whoever compiles it elsewhere sets them there.",
      ),
    );
  }

  return {
    el,
    reflect() {
      if (!project()) {
        const text = "Open a project to set what's particular to it.";
        el.replaceChildren(h("p", { class: "settings-note" }, text));
        return;
      }
      inputs = Object.entries(options().inputs);
      draw();
    },
    leave() {},
  };
}
