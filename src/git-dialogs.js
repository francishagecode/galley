// The dialogs of the Git integration, and the help it gives when an operation
// needs something first: a sign-in, a name for commits, a server's okay.

import { check, field, h, icon, iconButton, showDialog } from "./dom.js";
import { parseConflicts } from "./diff.js";
import { ask, git, isPhone, onGitProgress, open, paths, versionThumbUrl } from "./platform.js";
import { showContextMenu, timeAgo } from "./ui.js";

const PARENT_KEY = "galley.newProjectParent";

export const GIT_DOWNLOAD = "https://git-scm.com/downloads";
export const LFS_DOWNLOAD = "https://git-lfs.com";

export const link = (href, ...text) => h("a", { href, target: "_blank" }, ...text);

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ["kB", "MB", "GB"];
  let value = bytes / 1000;
  while (value >= 1000 && units.length > 1) {
    value /= 1000;
    units.shift();
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[0]}`;
}

/* ----- Progress ----- */

const progressListeners = new Set();
onGitProgress((progress) => progressListeners.forEach((listener) => listener(progress)));

/** Calls `listener(text)` with how far a clone, fetch or push is, until stopped. */
export function watchProgress(listener) {
  const show = ({ label, percent }) => listener(`${label} ${percent}%`);
  progressListeners.add(show);
  return () => progressListeners.delete(show);
}

/* ----- Who commits, and signing in ----- */

function identityFields({ name = "", email = "" } = {}) {
  const nameField = field("Your name", { value: name, autocomplete: "name" });
  const emailField = field(
    "Email",
    { type: "email", value: email, autocomplete: "email" },
    "Anyone who gets the project can see these. For GitHub, use an address of your account there.",
  );
  return {
    fields: [nameField, emailField],
    save: () => git("setIdentity", { name: nameField.input.value, email: emailField.input.value }),
  };
}

/** Asks for the name and address on commits; whether they were given. */
export async function askIdentity() {
  const { fields, save } = identityFields(await git("identity"));
  return showDialog({
    title: "Your name on commits",
    intro:
      "Every commit says who made it. This is saved in Git's own settings, for all your projects on this device.",
    body: fields,
    submit: "Save",
    onSubmit: save,
  });
}

const TOKEN_PAGES = {
  "github.com": "https://github.com/settings/tokens/new?description=Galley&scopes=repo",
  "gitlab.com":
    "https://gitlab.com/-/user_settings/personal_access_tokens?name=Galley&scopes=read_repository,write_repository",
  "codeberg.org": "https://codeberg.org/user/settings/applications",
  "bitbucket.org": "https://id.atlassian.com/manage-profile/security/api-tokens",
};

/** Asks to sign in to a server; whether that worked. `problem` says why it's needed. */
export async function askSignIn({ host, signedInAs, problem } = {}) {
  const isGitHub = host === "github.com";
  const page = TOKEN_PAGES[host];
  const user = field("User name", { value: signedInAs ?? "" });
  const secret = field(isGitHub || page ? "Token" : "Password or token", { type: "password" });
  const steps = isGitHub
    ? h(
        "ol",
        { class: "steps" },
        h("li", {}, link(page, "Make a token on GitHub"), ". The right box is ticked already."),
        h("li", {}, "Press “Generate token” at the bottom of that page, and copy it."),
        h("li", {}, "Paste it here."),
      )
    : page &&
      h(
        "p",
        { class: "modal-intro" },
        link(page, `Make a token on ${host}`),
        ", and paste it here.",
      );
  const result = await showDialog({
    title: `Sign in to ${isGitHub ? "GitHub" : host}`,
    intro:
      problem ??
      (signedInAs
        ? `${host} didn't accept the sign-in for ${signedInAs}, or that account can't change this repository.`
        : "A token works like a password that's only for this app. You can take it back at any time."),
    body: [steps, !isGitHub && user, secret],
    submit: "Sign In",
    setup: () => queueMicrotask(() => (isGitHub ? secret : user).input.focus()),
    onSubmit: () => git("signIn", { host, username: user.input.value, secret: secret.input.value }),
  });
  if (result && !result.saved) {
    await ask({
      type: "info",
      message: "You're signed in until Galley closes.",
      detail:
        "This device has no keychain to store the token safely, so Galley doesn't. A keyring such as GNOME Keyring or KWallet changes that.",
      buttons: ["OK"],
    });
  }
  return Boolean(result);
}

/**
 * Runs `fn(options)`, and when it fails for want of something the user can
 * give, asks for it and runs it again.
 */
export async function withHelp(fn) {
  const options = {};
  for (;;) {
    try {
      return await fn(options);
    } catch (e) {
      const cancelled = Object.assign(new Error("Cancelled."), { code: "cancelled" });
      if (e.code === "auth" && e.host) {
        if (!(await askSignIn({ host: e.host, signedInAs: e.signedInAs }))) throw cancelled;
      } else if (e.code === "identity") {
        if (!(await askIdentity())) throw cancelled;
      } else if (e.code === "host-unknown" && !options.trustHost) {
        const trust = await ask({
          message: `Connect to ${e.host}?`,
          detail:
            "This device hasn't connected there with SSH before, so it can't tell whether it's the real one. It will remember it from now on.",
          confirm: "Connect",
          cancel: "Cancel",
        });
        if (!trust) throw cancelled;
        options.trustHost = true;
      } else {
        throw e;
      }
    }
  }
}

/* ----- Media ----- */

const LARGE_FILE = 50e6;
const LARGE_TOTAL = 500e6;

/** The three ways to keep media, to pick from. `stats` is `{ count, bytes, largest }`. */
function mediaChoice({ value = "git", lfs, stats = { count: 0, bytes: 0, largest: 0 } }) {
  const name = `media-${Math.random()}`;
  const suggestLfs = stats.largest > LARGE_FILE || stats.bytes > LARGE_TOTAL;
  const option = (mode, title, description, { disabled = false, badge } = {}) =>
    h(
      "label",
      { class: "choice" },
      h("input", { type: "radio", name, value: mode, checked: mode === value, disabled }),
      h(
        "span",
        { class: "choice-text" },
        h("b", {}, title, badge && h("span", { class: "choice-badge" }, badge)),
        h("small", {}, ...[description].flat()),
      ),
    );
  const el = h(
    "div",
    { class: "choices", role: "radiogroup", "aria-label": "Media" },
    option(
      "git",
      "With the text",
      "In the repository like everything else. The simplest, and right for most projects.",
      { badge: suggestLfs ? null : "Suggested" },
    ),
    option(
      "lfs",
      "In Git LFS",
      lfs
        ? "For large images and files that change often. Git keeps a small stand-in for each one, and the server stores the files separately (free up to a limit on GitHub)."
        : ["For large files. Needs Git LFS, which isn't installed. ", link(LFS_DOWNLOAD, "Get it")],
      { disabled: !lfs, badge: suggestLfs ? "Suggested" : null },
    ),
    option(
      "local",
      "Not in Git",
      "New images stay on this device only. Nobody else gets them with the project, and they have no history.",
    ),
  );
  return {
    el,
    get value() {
      return el.querySelector("input:checked")?.value ?? "git";
    },
  };
}

const mediaSummary = ({ count, bytes }) =>
  count ? ` (${plural(count, "file")} here, ${formatBytes(bytes)})` : "";

/** Asks how to start tracking the project in `root`; whether it's tracked now. */
export async function askStart({ root, name, stats, media }) {
  const { lfs, identity } = await git("tools");
  const known = identity.name && identity.email;
  const who = known ? null : identityFields(identity);
  const choice = mediaChoice({ value: media === "lfs" && !lfs ? "git" : media, lfs, stats });
  return showDialog({
    title: `Track ${name} with Git`,
    intro:
      "Git keeps every version you commit, so you can look back, compare and undo. It all stays on this device until you publish it.",
    body: [
      h("h3", {}, "Images and other media", h("span", { class: "dim" }, mediaSummary(stats))),
      choice.el,
      ...(who?.fields ?? []),
    ],
    submit: "Start Tracking",
    className: "wide",
    async onSubmit() {
      if (who) await who.save();
      await git("init", root, { media: choice.value, message: `Start ${name}` });
    },
  });
}

/**
 * Where the project is published and how it keeps media. `apply(fn)` runs a
 * change of the project's files. Resolves to `{ media }` when that changed.
 */
export async function askRepositorySettings({ root, status, stats, apply, publish }) {
  const { media, remotes } = status;
  const origin = remotes.find((remote) => remote.name === "origin") ?? remotes[0];
  const choice = mediaChoice({ value: media.mode, lfs: media.installed, stats });
  const address = field("Address on the server", {
    value: origin?.url ?? "",
    placeholder: "https://github.com/you/project.git",
  });
  const note = h("p", { class: "modal-note", hidden: true });
  const notes = {
    lfs: "Images already here move to Git LFS with your next commit. Older versions keep theirs as they are.",
    git: "The media moves back into the repository with your next commit.",
    local:
      "Images already in the repository stay in it, so nobody loses them. Only new ones are left out.",
  };
  choice.el.addEventListener("change", () => {
    note.hidden = choice.value === media.mode;
    note.textContent = notes[choice.value];
  });
  return showDialog({
    title: "Repository settings",
    body: [
      h("h3", {}, "Images and other media", h("span", { class: "dim" }, mediaSummary(stats))),
      choice.el,
      note,
      h("h3", {}, "Server"),
      origin
        ? address
        : h(
            "p",
            { class: "modal-intro" },
            "This project is only on this device. ",
            h(
              "button",
              { type: "button", class: "link-button", id: "settings-publish" },
              "Publish…",
            ),
          ),
      origin?.page && h("p", { class: "modal-intro" }, link(origin.page, "Open in the browser")),
    ],
    submit: "Save",
    className: "wide",
    setup({ el, close }) {
      queueMicrotask(() => el.querySelector("input:checked")?.focus());
      el.querySelector("#settings-publish")?.addEventListener("click", () => {
        close();
        publish();
      });
    },
    async onSubmit() {
      const url = address.input.value.trim();
      if (origin && url !== origin.url) {
        if (!url) {
          const ok = await ask({
            message: "Disconnect this project from the server?",
            detail: "It stays on this device and on the server; they just stop being connected.",
            confirm: "Disconnect",
            cancel: "Cancel",
          });
          if (!ok) return false;
        }
        await git("setRemote", root, { url });
      }
      if (choice.value === media.mode) return {};
      const mode = choice.value;
      const { tracked } = await withHelp(() => apply(() => git("setMedia", root, { mode })));
      return { media: mode, tracked };
    },
  });
}

/* ----- Getting a repository, and publishing one ----- */

/** `https://github.com/ada/my-book.git` → `my-book`. */
const nameFromAddress = (url) =>
  /([^/:\\]+?)(?:\.git)?[/\\]*$/.exec(url.trim().replace(/[?#].*$/, ""))?.[1] ?? "";

/** Asks for a repository to copy here; resolves to its new folder. */
export async function askClone() {
  const tools = await git("tools");
  if (!tools.git) return showNoGit(tools);
  let parent = null;
  try {
    parent = localStorage.getItem(PARENT_KEY);
  } catch {}
  parent ||= (await paths()).documents;

  const address = field(
    "Address of the repository",
    { placeholder: "https://github.com/someone/project" },
    "Copy it from the project's page. For GitHub, someone/project is enough.",
  );
  const name = field("Name of the folder");
  const where = h("span", { class: "location-path" });
  const showPath = () => {
    where.textContent = `${parent.replace(/[\\/]$/, "")}/${name.input.value.trim()}`;
    where.title = where.textContent;
  };
  let named = false;
  address.input.addEventListener("input", () => {
    if (!named) name.input.value = nameFromAddress(address.input.value);
    showPath();
  });
  name.input.addEventListener("input", () => {
    named = true;
    showPath();
  });
  const browse = async () => {
    const chosen = await open({
      directory: true,
      defaultPath: parent,
      title: "Put the project in…",
    });
    if (chosen) parent = chosen;
    showPath();
  };
  showPath();

  let working;
  return showDialog({
    title: "Clone a repository",
    intro:
      "Gets a copy of a project that's on GitHub or another Git server, with all its versions.",
    body: [
      address,
      name,
      h(
        "div",
        { class: "field", hidden: isPhone }, // it has one place for them
        h("span", {}, "Location"),
        h(
          "div",
          { class: "location" },
          where,
          h("button", { type: "button", class: "ghost-btn", on: { click: browse } }, "Change…"),
        ),
      ),
    ],
    submit: "Clone",
    onCancel: () => git("cancel"),
    setup: ({ setBusy }) => (working = (text) => setBusy(true, text)),
    async onSubmit() {
      if (!address.input.value.trim()) throw new Error("Enter the address of a repository.");
      working("Connecting…");
      const stop = watchProgress((text) => working(text));
      try {
        const dir = await withHelp((options) =>
          git("clone", {
            url: address.input.value,
            parent,
            name: name.input.value,
            ...options,
          }),
        );
        try {
          localStorage.setItem(PARENT_KEY, parent);
        } catch {}
        return dir;
      } finally {
        stop();
      }
    },
  });
}

/** Says Git is missing, with a way to get it. */
export async function showNoGit({ version }) {
  await showDialog({
    title: version ? "Git is too old" : "Git isn't installed",
    intro: version
      ? `This device has Git ${version}, and Galley needs 2.28 or newer.`
      : "Galley uses the Git on your device, and couldn't find it.",
    body: [h("p", { class: "modal-intro" }, link(GIT_DOWNLOAD, "Get Git"), ", then try again.")],
    submit: null,
    cancel: "Close",
  });
}

/** Asks where to publish the project, and does; whether it's on a server now. */
export function askPublish({ root, name }) {
  const kind = `publish-${Math.random()}`;
  const repository = field("Name on GitHub", { value: name.trim().replace(/[^\w.-]+/g, "-") });
  const isPrivate = check("Private: only people you invite can see it", true);
  const address = field("Address of the repository", {
    placeholder: "https://git.example.org/you/project.git",
  });
  const github = h("div", { class: "choice-body" }, repository, isPrivate);
  const other = h(
    "div",
    { class: "choice-body", hidden: true },
    h(
      "p",
      { class: "modal-intro" },
      "Make an empty repository there first, then paste its address.",
    ),
    address,
  );
  const option = (value, title, checked) =>
    h(
      "label",
      { class: "choice" },
      h("input", { type: "radio", name: kind, value, checked }),
      h("span", { class: "choice-text" }, h("b", {}, title)),
    );
  const choices = h(
    "div",
    { class: "choices", role: "radiogroup", "aria-label": "Where to publish" },
    option("github", "A new repository on GitHub", true),
    github,
    option("other", "A repository I already have, on any server", false),
    other,
  );
  const picked = () => choices.querySelector("input[type=radio]:checked").value;
  choices.addEventListener("change", () => {
    github.hidden = picked() !== "github";
    other.hidden = picked() === "github";
    (picked() === "github" ? repository : address).input.focus();
  });
  let working;
  return showDialog({
    title: "Publish the project",
    intro:
      "Puts the project and its versions on a server, as a backup and to share with others. After this, one button keeps both in step.",
    body: [choices],
    submit: "Publish",
    onCancel: () => git("cancel"),
    setup: ({ setBusy }) => (working = (text) => setBusy(true, text)),
    async onSubmit() {
      working("Connecting…");
      const stop = watchProgress((text) => working(text));
      try {
        if (picked() === "github") {
          await withHelp(() =>
            git("createOnGitHub", root, {
              name: repository.input.value,
              isPrivate: isPrivate.input.checked,
            }),
          );
        } else {
          if (!address.input.value.trim()) throw new Error("Enter the address of a repository.");
          await git("setRemote", root, { url: address.input.value });
        }
        try {
          await withHelp((options) => git("push", root, options));
        } catch (e) {
          // It may be the wrong address, so don't leave the project tied to it.
          if (picked() === "other") await git("setRemote", root, { url: "" });
          throw e;
        }
      } finally {
        stop();
      }
    },
  });
}

/* ----- Branches ----- */

/** Asks for a name; resolves to what `onSubmit(name)` does. */
export function askName({ title, intro, label = "Name", value = "", submit, onSubmit }) {
  const name = field(label, { value });
  return showDialog({
    title,
    intro,
    body: [name],
    submit,
    onSubmit: () => onSubmit(name.input.value),
  });
}

/**
 * The branches, to go to one, make, merge, rename or delete them. The
 * `actions` do it: `switchTo(branch)`, `merge(branch)`, `create()`; each
 * resolves to whether the dialog is done.
 */
export function showBranches({ root, actions }) {
  const list = h("div", { class: "branch-list" });
  let done = null;

  async function render() {
    const { local, remote } = await git("branches", root);
    const row = (branch) => {
      const act = (fn) => async () => {
        if (await fn(branch)) done();
      };
      const menu = (e) =>
        showContextMenu(e, [
          {
            label: "Merge into Current Branch",
            action: act(actions.merge),
            disabled: branch.current,
          },
          ...(branch.remote
            ? []
            : [
                "-",
                { label: "Rename…", action: () => rename(branch) },
                { label: "Delete…", action: () => remove(branch), disabled: branch.current },
              ]),
        ]);
      return h(
        "div",
        { class: `branch-row${branch.current ? " is-current" : ""}` },
        h(
          "button",
          {
            type: "button",
            class: "branch-main",
            disabled: branch.current,
            on: { click: act(actions.switchTo) },
          },
          icon(branch.current ? "check" : "branch"),
          h(
            "span",
            { class: "branch-text" },
            h("b", {}, branch.name),
            h("small", {}, `${timeAgo(branch.at)} · ${branch.subject}`),
          ),
        ),
        h("span", { class: "branch-note" }, branch.remote ? "on the server" : (branch.track ?? "")),
        iconButton("more", `More for ${branch.name}`, menu, { "data-tip": null }),
      );
    };
    list.replaceChildren(
      ...local.map(row),
      ...(remote.length ? [h("h3", {}, "Only on the server"), ...remote.map(row)] : []),
    );
  }

  async function rename(branch) {
    await askName({
      title: `Rename ${branch.name}`,
      value: branch.name,
      submit: "Rename",
      onSubmit: (to) => git("renameBranch", root, { name: branch.name, to }),
    });
    render();
  }

  async function remove(branch) {
    const ok = await ask({
      message: `Delete the branch ${branch.name}?`,
      detail: "Only on this device. A copy on the server stays there.",
      confirm: "Delete",
      cancel: "Cancel",
    });
    if (!ok) return;
    try {
      await git("deleteBranch", root, { name: branch.name });
    } catch (e) {
      const force =
        e.code === "unmerged" &&
        (await ask({
          type: "warning",
          message: `${branch.name} has commits that aren't in any other branch.`,
          detail: "Deleting it loses them.",
          confirm: "Delete Anyway",
          cancel: "Keep",
        }));
      if (force) await git("deleteBranch", root, { name: branch.name, force: true });
      else if (e.code !== "unmerged") await ask({ message: e.message, buttons: ["OK"] });
    }
    render();
  }

  render();
  return showDialog({
    title: "Branches",
    intro:
      "A branch is a line of versions of its own: a place to try something without touching the main one. Merge it when it's good.",
    body: [list],
    submit: "New Branch…",
    cancel: "Close",
    className: "wide",
    setup({ close }) {
      done = () => close(true);
    },
    onSubmit: async () => Boolean(await actions.create()),
  });
}

/* ----- Conflicts ----- */

/** Decides a file that was changed on both sides; whether it was settled. */
export async function askConflict({ root, change, theirName }) {
  const { ours, theirs, text, byHand } = await git("conflict", root, { path: change.path });
  const parts = text === null ? null : parseConflicts(text);
  const name = change.path.split("/").pop();
  if (!parts || parts.every((part) => typeof part === "string")) {
    return askWholeFile({
      root,
      change,
      name,
      ours,
      theirs,
      theirName,
      byHand,
      broken: text !== null,
    });
  }

  // `use` for each conflict: "ours", "theirs", "both", or null while undecided.
  const conflicts = parts.filter((part) => typeof part !== "string");
  const uses = new Map(conflicts.map((conflict) => [conflict, null]));
  const texts = new Map();
  const left = h("p", { class: "modal-note" });
  const chosen = (conflict) => {
    const use = uses.get(conflict);
    if (use !== "both") return conflict[use] ?? "";
    const gap = conflict.ours && !conflict.ours.endsWith("\n") ? "\n" : "";
    return conflict.ours + gap + conflict.theirs;
  };
  let submitButton = null;
  const update = () => {
    const open = conflicts.filter((conflict) => uses.get(conflict) === null).length;
    left.textContent = open
      ? `${plural(open, "place")} still to decide.`
      : "All decided. You can still change the text in the boxes.";
    submitButton.disabled = open > 0;
  };

  const context = (part, first, last) => {
    const all = part.replace(/\n$/, "").split("\n");
    // Just the lines next to a conflict; the rest is settled anyway.
    const head = first ? [] : all.slice(0, 2);
    const tail = last ? [] : all.slice(-2);
    const shown =
      all.length <= 4 && !first && !last
        ? all
        : [...head, ...(all.length > 2 ? ["⋯"] : []), ...tail];
    return h("pre", { class: "merge-context" }, shown.join("\n"));
  };

  const block = (conflict) => {
    const result = h("textarea", { class: "merge-result", spellcheck: false, hidden: true });
    result.setAttribute("aria-label", "What to keep");
    result.addEventListener("input", () => texts.set(conflict, result.value));
    const buttons = [];
    const choose = (use) => {
      uses.set(conflict, use);
      texts.delete(conflict);
      result.hidden = false;
      result.value = chosen(conflict);
      result.rows = Math.min(12, result.value.split("\n").length);
      for (const button of buttons) {
        button.setAttribute("aria-pressed", String(button.dataset.use === use));
      }
      update();
    };
    const button = (use, label) => {
      const el = h(
        "button",
        { type: "button", class: "btn-outline sm", "aria-pressed": "false" },
        label,
      );
      el.dataset.use = use;
      el.addEventListener("click", () => choose(use));
      buttons.push(el);
      return el;
    };
    const side = (title, content, use, label) =>
      h(
        "div",
        { class: `merge-side is-${use}` },
        h("div", { class: "merge-title" }, h("span", {}, title), button(use, label)),
        h("pre", {}, content || h("em", {}, "Nothing here")),
      );
    return h(
      "div",
      { class: "merge-block" },
      h(
        "div",
        { class: "merge-sides" },
        side("Yours", conflict.ours, "ours", "Keep Yours"),
        side(theirName, conflict.theirs, "theirs", "Keep Theirs"),
      ),
      h("div", { class: "merge-both" }, button("both", "Keep Both")),
      result,
    );
  };

  return showDialog({
    title: `Decide what to keep in ${name}`,
    intro:
      "The same lines were changed on both sides. Everything else has been put together already.",
    body: [
      h(
        "div",
        { class: "merge" },
        parts.map((part, i) =>
          typeof part === "string" ? context(part, i === 0, i === parts.length - 1) : block(part),
        ),
      ),
      left,
    ],
    submit: "Use This",
    className: "extra-wide",
    setup(dialog) {
      submitButton = dialog.submitButton;
      update();
    },
    async onSubmit() {
      const text = parts
        .map((part) => (typeof part === "string" ? part : (texts.get(part) ?? chosen(part))))
        // A box loses its last line break when it's edited away; keep lines apart.
        .map((part, i) =>
          part && i < parts.length - 1 && !part.endsWith("\n") ? `${part}\n` : part,
        )
        .join("");
      await git("resolve", root, { path: change.path, use: "text", text });
    },
  });
}

/**
 * One side or the other: images, files Git can't merge, and files one side
 * deleted. A file whose conflict marks are gone was probably settled `byHand` in
 * the editor, so that can stay; with `broken` marks it's still being worked on.
 */
function askWholeFile({ root, change, name, ours, theirs, theirName, byHand, broken }) {
  const group = `side-${Math.random()}`;
  const suggested = byHand ? "current" : "ours";
  const side = (use, title, there, note) => {
    const picture =
      there && change.media
        ? h("img", {
            alt: "",
            src: versionThumbUrl(use === "ours" ? ":2" : ":3", change.path, 512),
          })
        : null;
    picture?.addEventListener("error", () => picture.remove());
    return h(
      "label",
      { class: "choice merge-whole" },
      h("input", { type: "radio", name: group, value: use, checked: use === suggested }),
      h(
        "span",
        { class: "choice-text" },
        h("b", {}, title),
        h("small", {}, note ?? (there ? "Keep this file" : "Deleted here: leave it out")),
        picture,
      ),
    );
  };
  const choices = h(
    "div",
    { class: "choices merge-choices", role: "radiogroup", "aria-label": "Version to keep" },
    byHand && side("current", "As it is now", true, "Keep your edits"),
    side("ours", "Yours", ours),
    side("theirs", theirName, theirs),
  );
  return showDialog({
    title: `Which ${name}?`,
    intro: broken
      ? "Some of the conflict marks in it are gone. Cancel to finish editing it by hand, or keep one side and lose those edits."
      : byHand
        ? "It was changed on both sides, and has no conflict marks in it any more."
        : ours && theirs
          ? "It was changed on both sides, and only one can stay."
          : "One side changed it, and the other deleted it.",
    body: [choices],
    submit: "Use This",
    className: "wide",
    onSubmit: () =>
      git("resolve", root, {
        path: change.path,
        use: choices.querySelector("input:checked").value,
      }),
  });
}
