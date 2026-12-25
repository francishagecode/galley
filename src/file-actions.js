// What can be done with a project's files: making, renaming, copying, putting
// them in the document and throwing them away. Renaming or moving one keeps the
// paths the other files have to it right.

import { ask } from "./platform.js";
import { field, showDialog } from "./dom.js";
import { updateReferences, writePath } from "./references.js";

/** Files Typst reads as source. */
export const isTypst = (name) => /\.typ$/i.test(name);

/** Other files worth opening in a text editor: bibliographies, data and notes. */
export const isText = (name) =>
  /\.(bib|ya?ml|toml|json|csv|tsv|txt|md|xml|csl|tmtheme)$/i.test(name);

/** Markup that puts the file at `path`, as written in the document, in it; null for others. */
export function markupFor(path) {
  const ext = /\.([a-z]+)$/i.exec(path)?.[1].toLowerCase();
  const quoted = `"${path}"`;
  switch (ext) {
    case "typ":
      return `#include ${quoted}`;
    case "bib":
      return `#bibliography(${quoted})`;
    case "yml":
      return `#yaml(${quoted})`;
    case "csv":
    case "json":
    case "toml":
    case "xml":
    case "yaml":
      return `#${ext}(${quoted})`;
    case "txt":
    case "md":
      return `#read(${quoted})`;
    default:
      return null;
  }
}

// Folders the engine's listing leaves out (see walk_project in engine/src/lib.rs).
const UNLISTED = new Set(["node_modules", "target", "dist", "build", "__pycache__"]);

/**
 * What's wrong with `rel` as the path of a file in the project, or null. `files`
 * are the project's (as the engine lists them), and `self` the one being renamed.
 */
export function pathProblem(rel, files, self) {
  const parts = rel.split("/");
  if (!rel) return "Give it a name.";
  if (parts.some((part) => !part)) return "There's a name missing between the slashes.";
  if (parts.some((part) => part === "." || part === "..")) return "It has to stay in the project.";
  if (parts.some((part) => part.startsWith("."))) {
    return "Names that begin with a dot are hidden, so it wouldn't show here.";
  }
  const unlisted = parts.find((part) => UNLISTED.has(part));
  if (unlisted)
    return `What's called “${unlisted}” isn't shown here: it's usually made by a program.`;
  if (/[<>:"|?*\\]/.test(rel)) return "Names can't have any of < > : \" | ? * \\ in them.";
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (files.some((f) => same(f.rel_path, rel) && !(self && same(f.rel_path, self)))) {
    return "There's already something with that name.";
  }
  return null;
}

/**
 * `project()` is `{ root, files, entry }` (null unless it's a folder). `hold(fn)`
 * runs `fn` with everything saved and the editor held still. `read(path)` gives
 * a file's text. `moved(from, to)` is called (in `hold`) once a file or folder is
 * at its new path, both relative to the project, and resolves to a function
 * from old to new full paths. `removed(paths)` is called (in `hold`) once those are in the
 * trash. `edit(byPath)` makes edits in files, and saves them.
 * `uses(path)` tells whether the document has it in it.
 */
export function createFileActions({
  invoke,
  project,
  hold,
  read,
  moved,
  removed,
  edit,
  uses,
  refresh,
  saveAll,
  open,
  insert,
  flash,
}) {
  const absolute = (rel) => `${project().root.replace(/[\\/]$/, "")}/${rel}`;
  const relative = (path) => project().files.find((f) => f.path === path)?.rel_path;

  /** Asks for a path in the project; `use(rel)` does something with it. */
  function askPath({ title, submit, value, self, hint, ext, use }) {
    const path = field("Name", { value }, hint);
    const typed = () => {
      const rel = path.input.value.trim();
      const plain = ext && rel && !rel.endsWith("/") && !/\.[^./]+$/.test(rel);
      return plain ? rel + ext : rel;
    };
    return showDialog({
      title,
      body: [path],
      submit,
      setup() {
        // After the dialog has selected all of it: only the name, as that's
        // most often what changes.
        queueMicrotask(() => {
          const name = value.lastIndexOf("/") + 1;
          const dot = value.lastIndexOf(".");
          path.input.setSelectionRange(name, dot > name ? dot : value.length);
        });
      },
      async onSubmit() {
        const rel = typed();
        const problem = pathProblem(rel, project().files, self);
        if (problem) throw new Error(problem);
        await use(rel);
      },
    });
  }

  const actions = {
    /** Makes a file, in `folder` (relative) to start with, and opens it. */
    async create(folder = "") {
      let made = null;
      await askPath({
        title: "New file",
        submit: "Create",
        value: folder ? `${folder}/` : "",
        ext: ".typ",
        hint: "A Typst file unless you give it another ending. Folders that aren't there are made.",
        async use(rel) {
          await invoke("create_file", { path: absolute(rel), content: "" });
          made = rel;
        },
      });
      if (!made) return;
      await refresh();
      const file = project()?.files.find((f) => f.rel_path === made);
      if (file) await open(file.path);
    },

    /**
     * Asks where a part of a file should go (`value` to start with), and makes a
     * file there with what `text(rel)` gives. `made(rel)` is called after.
     */
    async createPart({ title, value, text, made }) {
      await askPath({
        title,
        submit: "Move",
        value,
        ext: ".typ",
        hint: "The new file's path in the project. It's included where the section is now.",
        async use(rel) {
          if (!isTypst(rel)) throw new Error("It has to be a Typst file, ending in .typ.");
          await invoke("create_file", { path: absolute(rel), content: text(rel) });
          await made(rel);
        },
      });
      await refresh();
    },

    /** Renames or moves the file or folder at `path`. */
    async rename(path) {
      const { files, root } = project();
      const from = relative(path);
      if (!from) return;
      let updated = 0;
      await askPath({
        title: "Rename or move",
        submit: "Rename",
        value: from,
        self: from,
        hint: "Its path in the project. Files that include it are changed to match.",
        async use(to) {
          if (to === from) return;
          if (to.startsWith(`${from}/`)) throw new Error("A folder can't go inside itself.");
          const all = files.filter((f) => !f.is_dir);
          const names = new Set(all.map((f) => f.rel_path));
          const edits = new Map();
          let now;
          await hold(async () => {
            // Worked out before anything moves, from what was just saved.
            for (const file of all.filter((f) => isTypst(f.name))) {
              const text = await read(file.path).catch(() => "");
              const changes = updateReferences(text, file.rel_path, { from, to, files: names });
              if (changes.length) edits.set(file.path, changes);
            }
            await invoke("rename_path", { from: path, to: `${root.replace(/[\\/]$/, "")}/${to}` });
            now = await moved(from, to);
          });
          updated = edits.size;
          await edit(new Map([...edits].map(([file, changes]) => [now(file), changes])));
        },
      });
      if (updated) flash(`Changed the paths in ${updated} file${updated === 1 ? "" : "s"} too.`);
    },

    async duplicate(path) {
      await saveAll();
      const copy = await invoke("duplicate_file", { path });
      await refresh();
      const file = project()?.files.find((f) => f.path === copy);
      if (file) await open(file.path);
    },

    async remove(path) {
      const { files } = project();
      const it = files.find((f) => f.path === path);
      if (!it) return;
      const inside = files.filter((f) => !f.is_dir && f.rel_path.startsWith(`${it.rel_path}/`));
      const used = it.is_dir ? inside.some((f) => uses(f.path)) : uses(path);
      const ok = await ask({
        message: it.is_dir
          ? `Move ${it.name} and the ${inside.length} file${inside.length === 1 ? "" : "s"} in it to the trash?`
          : `Move ${it.name} to the trash?`,
        detail: used
          ? "The document uses it, so it won't compile until that's taken out too."
          : "You can get it back from the trash.",
        confirm: "Move to Trash",
        cancel: "Cancel",
      });
      if (!ok) return;
      await hold(async () => {
        await invoke("trash_file", { path });
        await removed([path, ...inside.map((f) => f.path)]);
      });
    },

    /** Puts what the file at `path` holds in the document, at the cursor of `into`. */
    insert(path, into) {
      const target = relative(path);
      const file = relative(into);
      const markup = target && file && markupFor(writePath(target, file));
      if (markup) insert(markup);
    },
  };

  // A failure is told where it happened, except in a dialog, which shows its own.
  const told =
    (action) =>
    async (...args) => {
      if (!project()) return;
      try {
        await action(...args);
      } catch (e) {
        const detail = e.message ?? String(e);
        ask({ type: "warning", message: "That didn't work.", detail, buttons: ["OK"] });
      }
    };
  return Object.fromEntries(Object.entries(actions).map(([name, fn]) => [name, told(fn)]));
}
