// The versions window: every commit on the left, with what hasn't been
// committed yet on top, and what the chosen one changed on the right.

import { renderPatch } from "./diff.js";
import { h, icon, iconButton } from "./dom.js";
import { assetThumbUrl, git, isPhone, versionThumbUrl } from "./platform.js";
import { timeAgo } from "./ui.js";

const PAGE = 50;
// Commits with more files than this start with their files folded.
const UNFOLDED = 8;
const PICTURE = /\.(png|jpe?g|gif|webp|svg|pdf)$/i;

export const KIND_NAMES = {
  new: "New",
  edited: "Edited",
  deleted: "Deleted",
  renamed: "Renamed",
  conflict: "Conflict",
};

const fullDate = (at) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" });

/**
 * Shows the window over the project in `root`, whose state is `status()`. Starts at
 * `oid` (null for the uncommitted changes) and `file` (its path) in it, or with
 * `only` lists just the versions of that file. The `actions` are for the
 * buttons; each resolves to "close", "reload", or nothing to leave it as it is:
 * `restoreAll(commit)`, `restoreFile(commit, file)`, `undo(commit)`,
 * `name(commit)`, `unname(tag)`, `branch(commit)` and `discard(files)`.
 */
export function showVersions({ root, status, oid = null, file = null, only = null, actions }) {
  let commits = [];
  let selected = null; // an oid, or "changes"
  let token = 0;

  const list = h("div", { class: "versions-list", role: "listbox", "aria-label": "Versions" });
  const detail = h("div", { class: "versions-detail" });
  const title = only ? `Versions of ${only.split("/").pop()}` : "Versions";
  const closeButton = iconButton("close", "Close", () => dialog.close(), { "data-tip": null });
  // A phone shows the list and the version one at a time.
  const backButton = isPhone && iconButton("chevron", "All versions", () => showDetail(false));
  const showDetail = (on) => dialog.classList.toggle("shows-detail", on);
  const dialog = h(
    "dialog",
    { class: "settings versions", "aria-label": title },
    h(
      "div",
      { class: "settings-window", tabIndex: -1, autofocus: true },
      h(
        "div",
        { class: "versions-side" },
        h(
          "header",
          { class: "versions-header" },
          icon("history"),
          h("h2", {}, title),
          isPhone && iconButton("close", "Close", () => dialog.close()),
        ),
        list,
      ),
      h("div", { class: "versions-main" }, h("header", {}, backButton, closeButton), detail),
    ),
  );

  const page = () => status().remotes?.find((remote) => remote.page)?.page;

  /** Runs one of the actions, and does what it says afterwards. */
  const run =
    (action, ...args) =>
    async () => {
      const then = await action(...args);
      if (then === "close") dialog.close();
      else if (then === "reload") load(selected);
    };

  /* ----- The list ----- */

  function row(id, content) {
    return h(
      "button",
      {
        type: "button",
        class: "version-row",
        role: "option",
        "data-id": id,
        "aria-selected": String(id === selected),
        on: { click: () => (select(id), showDetail(true)) },
      },
      ...content,
    );
  }

  function commitRow(commit) {
    return row(commit.oid, [
      h("b", {}, commit.subject || "No message"),
      h(
        "small",
        {},
        `${timeAgo(commit.at)} · ${commit.author}`,
        commit.unsent && h("span", { class: "chip", title: "Not on the server yet" }, "not sent"),
      ),
      (commit.tags.length > 0 || commit.branches.length > 0) &&
        h(
          "span",
          { class: "chips" },
          commit.tags.map((tag) => h("span", { class: "chip is-tag" }, icon("tag"), tag)),
          commit.branches.map((name) => h("span", { class: "chip" }, icon("branch"), name)),
        ),
    ]);
  }

  function renderList(more) {
    const { changes = [] } = status();
    const rows = [];
    if (!only && changes.length) {
      rows.push(
        row("changes", [
          h("b", {}, "Not committed yet"),
          h("small", {}, `${changes.length} changed ${changes.length === 1 ? "file" : "files"}`),
        ]),
      );
    }
    rows.push(...commits.map(commitRow));
    if (more) {
      const button = h("button", { type: "button", class: "btn-ghost sm" }, "Show older versions");
      button.addEventListener("click", async () => {
        button.disabled = true;
        const next = await git("log", root, { skip: commits.length, limit: PAGE, file: only });
        commits.push(...next.commits);
        renderList(next.more);
      });
      rows.push(button);
    }
    if (!rows.length) rows.push(h("p", { class: "versions-empty" }, "No versions yet."));
    const top = list.scrollTop;
    list.replaceChildren(...rows);
    list.scrollTop = top;
  }

  function select(id) {
    selected = id;
    for (const el of list.querySelectorAll(".version-row")) {
      const on = el.dataset.id === id;
      el.setAttribute("aria-selected", String(on));
      if (on) el.scrollIntoView({ block: "nearest" });
    }
    renderDetail();
  }

  list.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const rows = [...list.querySelectorAll(".version-row")];
    const at = rows.findIndex((el) => el.dataset.id === selected);
    const next = rows[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    next.focus();
    select(next.dataset.id);
  });

  /* ----- What a version changed ----- */

  async function renderDetail() {
    const mine = ++token;
    const commit = commits.find((c) => c.oid === selected) ?? null;
    if (!commit && selected !== "changes") {
      detail.replaceChildren(h("p", { class: "versions-empty" }, "Nothing to show yet."));
      return;
    }
    let files;
    try {
      files = commit ? await git("commitFiles", root, { oid: commit.oid }) : status().changes;
    } catch (e) {
      if (mine === token) detail.replaceChildren(h("p", { class: "versions-empty" }, e.message));
      return;
    }
    if (mine !== token) return;
    // For one file's versions, it first; it may have had another name.
    const wanted = file ?? only;
    const target =
      wanted &&
      (files.find((f) => f.path === wanted || f.from === wanted) ??
        files.find((f) => f.path.split("/").pop() === wanted.split("/").pop()));
    file = null;
    const sections = files.map((f) =>
      section(commit, f, target ? f === target : files.length <= UNFOLDED),
    );
    detail.replaceChildren(
      commit ? commitHeader(commit, files) : changesHeader(files),
      ...sections,
    );
    detail.scrollTop = 0;
    if (target) sections[files.indexOf(target)].scrollIntoView({ block: "start" });
  }

  function changesHeader(files) {
    return h(
      "div",
      { class: "version-header" },
      h("h3", {}, "Not committed yet"),
      h("p", { class: "dim" }, "What's different from the last commit."),
      files.every((f) => f.kind !== "conflict") &&
        h(
          "div",
          { class: "version-actions" },
          h(
            "button",
            { type: "button", class: "btn-outline sm", on: { click: run(actions.discard, files) } },
            icon("undo"),
            "Discard All…",
          ),
        ),
    );
  }

  function commitHeader(commit) {
    const button = (label, name, onClick) =>
      h(
        "button",
        { type: "button", class: "btn-outline sm", on: { click: onClick } },
        icon(name),
        label,
      );
    const id = h(
      "button",
      { type: "button", class: "link-button mono", title: "Copy the full ID" },
      commit.oid.slice(0, 7),
    );
    id.addEventListener("click", async () => {
      await navigator.clipboard.writeText(commit.oid);
      id.textContent = "Copied";
      setTimeout(() => (id.textContent = commit.oid.slice(0, 7)), 1200);
    });
    const current = commit.oid === status().head?.oid;
    return h(
      "div",
      { class: "version-header" },
      h("h3", {}, commit.subject || "No message"),
      commit.body && h("p", { class: "version-body" }, commit.body),
      h("p", { class: "dim" }, `${commit.author} · ${fullDate(commit.at)} · `, id),
      commit.tags.length > 0 &&
        h(
          "div",
          { class: "chips" },
          commit.tags.map((tag) =>
            h(
              "span",
              { class: "chip is-tag" },
              icon("tag"),
              tag,
              h(
                "button",
                {
                  type: "button",
                  title: "Remove this name",
                  "aria-label": `Remove the name ${tag}`,
                  on: { click: run(actions.unname, tag) },
                },
                icon("close"),
              ),
            ),
          ),
        ),
      h(
        "div",
        { class: "version-actions" },
        !current && button("Go Back to This…", "history", run(actions.restoreAll, commit)),
        commit.parents.length === 1 &&
          button("Undo This Commit…", "undo", run(actions.undo, commit)),
        button("Name It…", "tag", run(actions.name, commit)),
        button("Branch from Here…", "branch", run(actions.branch, commit)),
        page() &&
          !commit.unsent &&
          h(
            "a",
            { class: "btn-ghost sm", href: `${page()}/commit/${commit.oid}`, target: "_blank" },
            icon("external"),
            "Open in Browser",
          ),
      ),
    );
  }

  function section(commit, f, unfolded) {
    const body = h("div", { class: "file-diff" });
    const summary = h(
      "summary",
      {},
      icon("chevron"),
      h("span", { class: `kind is-${f.kind}` }, KIND_NAMES[f.kind]),
      h("span", { class: "file-name", title: f.path }, f.from ? `${f.from} → ${f.path}` : f.path),
    );
    const action = commit
      ? f.kind !== "deleted" && ["Restore This File", run(actions.restoreFile, commit, f)]
      : f.kind !== "conflict" && ["Discard…", run(actions.discard, [f])];
    if (action) {
      summary.append(
        h(
          "button",
          {
            type: "button",
            class: "btn-ghost sm",
            on: { click: (e) => (e.preventDefault(), action[1]()) },
          },
          action[0],
        ),
      );
    }
    const el = h("details", { class: "file-section", open: unfolded }, summary, body);
    let loaded = false;
    const show = async () => {
      if (loaded || !el.open) return;
      loaded = true;
      body.replaceChildren(await difference(commit, f));
    };
    el.addEventListener("toggle", show);
    show();
    return el;
  }

  async function difference(commit, f) {
    const say = (text) => h("p", { class: "dim file-note" }, text);
    let diff;
    try {
      const { path, from, kind } = f;
      const image = PICTURE.test(path);
      diff = await git("diff", root, { oid: commit?.oid, path, from, kind, image });
    } catch (e) {
      return say(e.message);
    }
    if (diff.kind === "text") return renderPatch(diff.patch);
    if (diff.kind === "image") {
      const picture = (rev, path, label) => {
        const url =
          rev === "disk"
            ? assetThumbUrl(f.abs, 1024, f.modified ?? 0)
            : versionThumbUrl(rev, path, 1024);
        const img = h("img", { alt: label, src: url });
        img.addEventListener("error", () => img.replaceWith(say("No preview")));
        return h("figure", {}, img, h("figcaption", {}, label));
      };
      return h(
        "div",
        { class: "image-diff" },
        diff.before && picture(diff.before, diff.beforePath, diff.after ? "Before" : "Deleted"),
        diff.after && picture(diff.after, f.path, diff.before ? "After" : "New"),
      );
    }
    if (diff.kind === "large") return say("Too large to show here.");
    if (diff.kind === "binary") return say("Not a text file, so there's nothing to compare.");
    return say(f.kind === "renamed" ? "Only the name changed." : "No text changed.");
  }

  /* ----- Opening ----- */

  async function load(select_) {
    const limit = Math.max(PAGE, commits.length);
    let result;
    try {
      result = await git("log", root, { limit, file: only });
    } catch (e) {
      detail.replaceChildren(h("p", { class: "versions-empty" }, e.message));
      return;
    }
    commits = result.commits;
    const has = (id) =>
      id === "changes" ? !only && status().changes.length > 0 : commits.some((c) => c.oid === id);
    renderList(result.more);
    select(has(select_) ? select_ : has("changes") ? "changes" : (commits[0]?.oid ?? null));
  }

  let pressedBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => (pressedBackdrop = e.target === dialog));
  dialog.addEventListener("click", (e) => {
    if (pressedBackdrop && e.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("cancel", (e) => {
    if (!isPhone || !dialog.classList.contains("shows-detail")) return;
    e.preventDefault();
    showDetail(false);
  });
  document.body.append(dialog);
  dialog.showModal();
  if (oid || file) showDetail(true);
  load(oid ?? "changes");
}
