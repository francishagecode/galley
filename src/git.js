// Git in the window: the sidebar's Git panel, the branch button in the title
// bar, and what their buttons do. The work itself happens in host/git.js;
// this keeps `status` (what it says about the open project) current, and shows
// it. Dialogs are in git-dialogs.js, the versions window in versions.js.

import { h, icon, iconButton, dialogOpen } from "./dom.js";
import {
  askConflict,
  askName,
  askPublish,
  askRepositorySettings,
  askStart,
  formatBytes,
  GIT_DOWNLOAD,
  LFS_DOWNLOAD,
  link,
  plural,
  showBranches,
  watchProgress,
  withHelp,
} from "./git-dialogs.js";
import { ask, git, onGitChanged, reveal } from "./platform.js";
import { showContextMenu, timeAgo } from "./ui.js";
import { KIND_NAMES, showVersions } from "./versions.js";

const RECENT = 6;
const MAX_ROWS = 300;
const FETCH_EVERY = 10 * 60e3;
// GitHub warns about files from 50 MB on, and refuses them from 100 MB.
const LARGE_FILE = 50e6;

const KIND_LETTERS = { new: "N", edited: "E", deleted: "D", renamed: "R", conflict: "!" };

const baseName = (path) => path.split("/").pop();

/** What a commit of `changes` could be called: "Update main.typ and 2 more files". */
export function suggestMessage(changes) {
  const kinds = new Set(changes.map((change) => change.kind));
  const [kind] = kinds;
  const verb =
    kinds.size === 1 ? { new: "Add", deleted: "Delete", renamed: "Rename" }[kind] : undefined;
  const names = changes.map((change) => baseName(change.path));
  if (changes.length > 2 && changes.every((change) => change.media)) {
    return `${verb ?? "Update"} ${changes.length} images`;
  }
  const rest = changes.length - 1;
  const what =
    rest === 0
      ? names[0]
      : rest === 1
        ? `${names[0]} and ${names[1]}`
        : `${names[0]} and ${rest} more files`;
  return `${verb ?? "Update"} ${what}`;
}

/**
 * Builds the panel in `panelEl` and the button in `chipEl`. The rest is what it
 * needs of the window: `badgeEl` for the number of changes; `project()` gives
 * `{ root, name, files }`; `saveAll()` saves every open file; `hold(fn)` does
 * that and runs something that changes the project's files, with the editor held
 * still, then brings the window up to date; `openFile(path)`; `flash(message)`;
 * `show()` brings the panel up; `changed()` is called when files' states (see
 * `kindOf`) may have changed, `moved()` when the project is at another commit or
 * branch than before; `settings`.
 */
export function createGit({ panelEl, chipEl, badgeEl, ...host }) {
  let status = null; // null until it's known
  let recent = [];
  let busy = null; // what's running: { text, cancel }
  let asked = 0;
  let lastFetch = 0;
  let kinds = new Map(); // full path → kind of change
  // Kept per project, so going back and forth doesn't lose them.
  const drafts = new Map(); // root → the message being written
  const skipped = new Map(); // root → Set of paths left out of the next commit
  let hint = null; // a message that says what was just done, better than a list of files

  const root = () => host.project()?.root ?? null;
  const left = () => {
    if (!skipped.has(root())) skipped.set(root(), new Set());
    return skipped.get(root());
  };
  const isReady = () => status?.state === "ready";
  const chosen = () => status.changes.filter((change) => !left().has(change.path));

  /* =================================================================
     Keeping up with the repository
     ----------------------------------------------------------------- */

  let latest = null; // the look that began last
  /** Looks at the repository again; resolves once the panel shows it. */
  const refresh = () => (latest = look());
  async function look() {
    const here = root();
    const mine = ++asked;
    if (!here) {
      status = null;
      render();
      return;
    }
    let next;
    try {
      next = await git("status", here);
    } catch (e) {
      next = { state: "blocked", message: e.message, detail: e.detail };
    }
    // Overtaken: the later one's answer is the one to go by, so that's to wait for.
    if (mine !== asked) return latest;
    if (here !== root()) return;
    const known = isReady() ? historyKey(status) : null;
    const place = isReady() ? placeKey(status) : null;
    status = next;
    if (isReady()) {
      if (place !== null && placeKey(status) !== place) host.moved();
      if (!status.changes.length) hint = null;
      const present = new Set(status.changes.map((change) => change.path));
      for (const path of left()) if (!present.has(path)) left().delete(path);
      if (historyKey(status) !== known) {
        const { commits } = await git("log", here, { limit: RECENT }).catch(() => ({
          commits: [],
        }));
        if (mine !== asked) return latest;
        recent = commits;
      }
    } else {
      recent = [];
    }
    render();
  }

  // The recent commits need reading again when one of these is different.
  const historyKey = (s) =>
    [s.gitDir, s.prefix, s.head?.oid, s.ahead, s.upstream, s.remotes.length].join("\n");

  const placeKey = (s) => `${s.head?.oid} ${s.branch}`;

  let refreshTimer = null;
  /** `refresh`, once things settle: files change in bursts. */
  function refreshSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (busy) refreshSoon();
      else refresh();
    }, 200);
  }
  onGitChanged(refreshSoon);

  /** Looks for new commits on the server now and then, quietly. */
  async function fetchQuietly() {
    if (!host.settings.gitAutoFetch || busy || !isReady() || !status.synced) return;
    if (!status.remotes.length || Date.now() - lastFetch < FETCH_EVERY) return;
    lastFetch = Date.now();
    const here = root();
    const looked = await git("fetchRemote", here, { background: true }).catch(() => false);
    if (looked && here === root() && !busy) refresh();
  }
  setInterval(() => document.hasFocus() && fetchQuietly(), 60e3);
  window.addEventListener("focus", () => {
    if (!root()) return;
    refreshSoon();
    fetchQuietly();
  });

  /* =================================================================
     Doing things
     ----------------------------------------------------------------- */

  /**
   * Runs `fn(options)` as the one thing going on, asking for what it turns out
   * to need (see `withHelp`), and shows what went wrong if it fails. Resolves to
   * what `fn` gave, or undefined.
   */
  async function run(text, fn, { cancel = false } = {}) {
    if (busy) {
      host.flash("Git is still working on something else.");
      return undefined;
    }
    busy = { text, cancel };
    renderBusy();
    const stop = watchProgress((progress) => {
      busy.text = progress;
      renderBusy();
    });
    try {
      return await withHelp(fn);
    } catch (e) {
      if (e.code !== "cancelled") await explain(e);
      return undefined;
    } finally {
      stop();
      busy = null;
      await refresh();
    }
  }

  /** Tells the user what went wrong, and what to do about it. */
  async function explain(e) {
    const files = e.files?.slice(0, 8).map((file) => `• ${file}`) ?? [];
    if (e.files?.length > 8) files.push(`• and ${e.files.length - 8} more`);
    const detail =
      e.code === "dirty"
        ? `${files.join("\n")}\n\nCommit these first, or discard or move them, and try again.`
        : e.code === "failed" && e.detail !== e.message
          ? e.detail
          : "";
    await ask({ type: "warning", message: e.message, detail, buttons: ["OK"] });
  }

  /** `run` for what changes the project's files. */
  const change = (text, fn) => run(text, (options) => host.hold(() => fn(options)));

  async function start() {
    const project = host.project();
    if (!project) return false;
    if (!(await host.saveAll())) return false;
    const done = await askStart({
      root: project.root,
      name: project.name,
      stats: mediaStats(),
      media: host.settings.gitMedia,
    }).catch(explain);
    await refresh();
    if (done) host.flash("Now tracked with Git");
    return Boolean(done);
  }

  /** How much media the project has: `{ count, bytes, largest }`. */
  function mediaStats() {
    const sizes = (host.project()?.files ?? [])
      .filter((file) => !file.is_dir && host.isMedia(file.name))
      .map((file) => file.size ?? 0);
    return {
      count: sizes.length,
      bytes: sizes.reduce((sum, size) => sum + size, 0),
      largest: Math.max(0, ...sizes),
    };
  }

  const commitMessage = () => (drafts.get(root()) ?? "").trim() || hint || suggestMessage(chosen());

  /** Commits the chosen changes; whether it did. */
  async function commit() {
    if (!isReady() || busy) return false;
    if (!(await host.saveAll())) {
      host.flash("Some files couldn't be saved, so nothing was committed.");
      return false;
    }
    await refresh();
    const changes = chosen();
    if (!changes.length || status.operation) return false;
    if (!(await checkLargeFiles(changes))) return false;
    const message = commitMessage();
    const paths = chosen().map((change) => change.path);
    const done = await run("Committing…", () => git("commit", root(), { paths, message }));
    if (!done) return false;
    drafts.delete(root());
    hint = null;
    messageEl.value = "";
    render();
    host.flash(`Committed “${message.split("\n")[0]}”`);
    return true;
  }

  /** Before committing very large files, offers LFS; whether to go ahead. */
  async function checkLargeFiles(changes) {
    const { mode, installed } = status.media;
    const large = changes.filter(
      (change) => change.size > LARGE_FILE && !(mode === "lfs" && change.media),
    );
    if (!large.length) return true;
    const list = large.map((change) => `• ${change.rel} (${formatBytes(change.size)})`).join("\n");
    const canUseLfs = installed && large.every((change) => /\.\w+$/.test(change.path));
    const choice = await ask({
      type: "warning",
      message:
        large.length === 1
          ? "This file is very large for Git."
          : "These files are very large for Git.",
      detail: `${list}\n\nEvery version of a file is kept for good, and GitHub refuses files over 100 MB.${
        canUseLfs
          ? " Git LFS is made for these."
          : installed
            ? ""
            : " Git LFS is made for these, but it isn't installed."
      }`,
      buttons: [...(canUseLfs ? ["Use Git LFS"] : []), "Commit Anyway", "Cancel"],
    });
    if (canUseLfs && choice === 0) {
      const alsoLfs = large.map((change) => change.path);
      const done = await change("Setting up Git LFS…", () =>
        git("setMedia", root(), { mode: "lfs", alsoLfs }),
      );
      return Boolean(done);
    }
    return choice === (canUseLfs ? 1 : 0);
  }

  async function undoCommit() {
    const { head } = status;
    const ok = await ask({
      message: `Take back the commit “${head.subject}”?`,
      detail: "Its changes stay as they are, to commit again.",
      confirm: "Take Back",
      cancel: "Cancel",
    });
    if (!ok) return;
    const result = await run("Taking back…", () => git("undoCommit", root()));
    if (!result) return;
    drafts.set(root(), result.message);
    messageEl.value = result.message;
    render();
    messageEl.focus();
  }

  /** Discards changes, after asking; whether it did. */
  async function discard(changes) {
    const fresh = changes.filter((change) => change.kind === "new");
    const edits = changes.length - fresh.length;
    const what = changes.length === 1 ? baseName(changes[0].path) : `${changes.length} files`;
    const ok = await ask({
      type: "warning",
      message: edits ? `Discard the changes to ${what}?` : `Move ${what} to the trash?`,
      detail: [
        edits && "Back to the last commit. The changes since then are lost.",
        fresh.length &&
          (edits ? "New files go to the trash." : "Not committed yet, so no version has it."),
      ]
        .filter(Boolean)
        .join(" "),
      confirm: edits ? "Discard" : "Move to Trash",
      cancel: "Cancel",
    });
    if (!ok) return false;
    const paths = changes.map((change) => change.path);
    await change("Discarding…", () => git("discard", root(), { paths }));
    return true;
  }

  /**
   * Puts this device and the server in step: gets what's new there, merges
   * it, and sends what's new here.
   */
  async function sync() {
    if (!isReady() || busy) return;
    if (!status.remotes.length) {
      await publish();
      return;
    }
    const here = root();
    lastFetch = Date.now();
    const result = await run(
      "Connecting…",
      async (options) => {
        let received = 0;
        let sent = 0;
        // Someone may send more between getting and sending: once more, then.
        for (let attempt = 0; ; attempt++) {
          await git("fetchRemote", here, options);
          let now = await git("status", here);
          if (now.behind) {
            busy.text = "Merging…";
            renderBusy();
            const merged = await host.hold(() => git("mergeUpstream", here));
            received += now.behind;
            if (merged.conflicts) return { conflicts: merged.conflicts };
            now = await git("status", here);
          }
          const unpublished = !now.upstream || now.upstreamGone;
          if (now.unborn || !now.branch || (!now.ahead && !unpublished)) break;
          try {
            await git("push", here, options);
            sent = now.ahead;
            break;
          } catch (e) {
            if (e.code !== "rejected" || attempt >= 2) throw e;
          }
        }
        return { received, sent };
      },
      { cancel: true },
    );
    if (!result) return;
    if (result.conflicts) {
      host.show();
      host.flash(`${plural(result.conflicts, "file")} changed on both sides. Decide what to keep.`);
      return;
    }
    const parts = [
      result.received && `got ${plural(result.received, "commit")}`,
      result.sent && `sent ${plural(result.sent, "commit")}`,
    ].filter(Boolean);
    const text = parts.join(" and ") || "everything is up to date";
    host.flash(text[0].toUpperCase() + text.slice(1));
  }

  async function publish() {
    if (!isReady() || busy) return;
    if (status.unborn) {
      host.flash("Commit something first, then publish it.");
      return;
    }
    const done = await askPublish({ root: root(), name: host.project().name });
    await refresh();
    if (!done) return;
    const [remote] = status.remotes ?? [];
    host.flash(remote?.host ? `Published to ${remote.host}` : "Published");
  }

  async function downloadMedia() {
    await change("Downloading media…", () => git("downloadMedia", root()));
  }

  async function repositorySettings() {
    if (!isReady() || busy) return;
    if (!(await host.saveAll())) return;
    const result = await askRepositorySettings({
      root: root(),
      status,
      stats: mediaStats(),
      apply: (fn) => host.hold(fn),
      publish,
    });
    if (result?.media) {
      hint = {
        git: "Keep media in the repository",
        lfs: "Keep media in Git LFS",
        local: "Leave new media out of Git",
      }[result.media];
    }
    await refresh();
    if (result?.media) host.flash("Commit to finish changing how media is kept.");
  }

  /* ----- Branches ----- */

  async function switchTo(branch) {
    const { name, remote } = branch;
    const done = await change("Switching…", () => {
      return git("switchBranch", root(), { name, remote }).then(() => true);
    });
    if (done) host.flash(`Now on ${name}`);
    return done;
  }

  async function mergeIn(branch) {
    const name = branch.remote ?? branch.name;
    const result = await change("Merging…", () => git("merge", root(), { name }));
    if (!result) return false;
    reportMerge(result, `Merged ${branch.name}`, `${branch.name} has nothing new`);
    return true;
  }

  function reportMerge({ conflicts, updated }, done, nothing) {
    if (conflicts) host.show();
    host.flash(
      conflicts
        ? `${plural(conflicts, "file")} changed on both sides. Decide what to keep.`
        : updated
          ? done
          : nothing,
    );
  }

  async function newBranch(commit = null) {
    const created = await askName({
      title: "New branch",
      intro: commit
        ? `Starts from “${commit.subject}”.`
        : "Starts from here, and takes your uncommitted changes along.",
      label: "Name",
      submit: "Create",
      onSubmit: (name) => host.hold(() => git("createBranch", root(), { name, oid: commit?.oid })),
    });
    await refresh();
    if (created) host.flash(`Now on ${created}`);
    return Boolean(created);
  }

  function branches() {
    if (!isReady() || busy) return;
    showBranches({
      root: root(),
      actions: { switchTo, merge: mergeIn, create: () => newBranch() },
    });
  }

  /* ----- Merges ----- */

  async function settle(conflict) {
    if (!(await host.saveAll())) return;
    try {
      const theirName = status.operation?.kind === "revert" ? "Before" : "Theirs";
      const done = await askConflict({ root: root(), change: conflict, theirName });
      if (done) await host.hold(async () => {});
    } catch (e) {
      await explain(e);
    }
    await refresh();
  }

  async function finishMerge() {
    if (!(await host.saveAll())) return;
    const done = await run("Finishing…", () => git("finishMerge", root()).then(() => true));
    if (done) host.flash("Merged");
  }

  async function abortMerge() {
    const ok = await ask({
      message: "Cancel the merge?",
      detail: "Everything goes back to how it was before, including what you decided so far.",
      confirm: "Cancel the Merge",
      cancel: "Keep Going",
    });
    if (ok) await change("Going back…", () => git("abortMerge", root()));
  }

  /* ----- Versions ----- */

  const versionActions = {
    async discard(changes) {
      return (await discard(changes)) ? "reload" : null;
    },
    async restoreAll(commit) {
      const ok = await ask({
        message: `Go back to “${commit.subject}”?`,
        detail:
          "The project's files become what they were then, as changes for you to look at and commit. Later versions stay in the history.",
        confirm: "Go Back",
        cancel: "Cancel",
      });
      if (!ok) return null;
      const done = await change("Going back…", () =>
        git("restoreAll", root(), { oid: commit.oid }).then(() => true),
      );
      if (!done) return null;
      hint = `Go back to “${commit.subject}”`;
      render();
      host.show();
      return "close";
    },
    async restoreFile(commit, file) {
      const restore = (force) =>
        host.hold(() => git("restoreFile", root(), { oid: commit.oid, path: file.path, force }));
      const done = await run("Restoring…", async () => {
        try {
          await restore(false);
        } catch (e) {
          if (e.code !== "dirty") throw e;
          const ok = await ask({
            type: "warning",
            message: `Replace ${baseName(file.path)} as it is now?`,
            detail: "It has changes that aren't committed, and those would be lost.",
            confirm: "Replace",
            cancel: "Cancel",
          });
          if (!ok) return false;
          await restore(true);
        }
        return true;
      });
      if (done) host.flash(`${baseName(file.path)} is back as it was. Commit to keep it.`);
      return done ? "close" : null;
    },
    async undo(commit) {
      const ok = await ask({
        message: `Undo “${commit.subject}”?`,
        detail: "Makes a new commit that reverses just this one. Everything after it stays.",
        confirm: "Undo It",
        cancel: "Cancel",
      });
      if (!ok) return null;
      const result = await change("Undoing…", () => git("revert", root(), { oid: commit.oid }));
      if (!result) return null;
      reportMerge(result, `Undid “${commit.subject}”`, "That's undone already");
      return result.conflicts ? "close" : "reload";
    },
    async name(commit) {
      const done = await askName({
        title: "Name this version",
        intro: "So you can find it later: “Sent to the publisher”, say. Others get the name too.",
        submit: "Save",
        onSubmit: (name) => withHelp(() => git("tag", root(), { oid: commit.oid, name })),
      });
      return done ? "reload" : null;
    },
    async unname(name) {
      const done = await run("", () => git("deleteTag", root(), { name }).then(() => true));
      return done ? "reload" : null;
    },
    async branch(commit) {
      return (await newBranch(commit)) ? "close" : null;
    },
  };

  /** Commits everything that changed, and brings the server in step if there's one. */
  async function saveAndSync() {
    if (!isReady() || busy) return;
    await host.saveAll();
    await refresh();
    if (!isReady()) return;
    if (status.operation || !status.branch) return void host.show();
    if (chosen().length && !(await commit())) return;
    if (status.remotes.length) await sync();
    else if (!status.changes.length) host.flash("Saved this version, on this device only");
  }

  /** Opens the versions window: at a commit, a changed file, or one file's versions. */
  async function versions({ oid, file, only } = {}) {
    if (!isReady()) return;
    await host.saveAll();
    await refresh();
    if (!isReady()) return;
    showVersions({ root: root(), status: () => status, oid, file, only, actions: versionActions });
  }

  /* =================================================================
     The panel
     ----------------------------------------------------------------- */

  const branchButton = h("button", { type: "button", class: "git-branch", title: "Branches" });
  branchButton.addEventListener("click", branches);
  const syncButton = h("button", { type: "button", class: "btn-outline sm git-sync" });
  syncButton.addEventListener("click", () => {
    if (busy?.cancel) git("cancel");
    else sync();
  });
  const moreButton = iconButton("more", "More", (e) => showContextMenu(e, moreMenu()));
  const bar = h("div", { class: "git-bar" }, branchButton, syncButton, moreButton);

  const notices = h("div", { class: "git-notices" });

  const messageEl = h("textarea", {
    class: "git-message",
    rows: 2,
    spellcheck: true,
    "aria-label": "What changed",
  });
  messageEl.addEventListener("input", () => drafts.set(root(), messageEl.value));
  messageEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commit();
    }
  });
  const commitButton = h("button", { type: "button", class: "btn-primary sm git-commit" });
  commitButton.addEventListener("click", commit);
  const commitMore = h(
    "button",
    {
      type: "button",
      class: "btn-primary sm git-commit-more",
      "aria-label": "More ways to commit",
    },
    icon("chevron"),
  );
  commitMore.addEventListener("click", (e) => {
    const none = !chosen().length;
    showContextMenu(e, [
      {
        label: status.remotes.length ? "Commit and Sync" : "Commit and Publish…",
        action: async () => (await commit()) && sync(),
        disabled: none,
      },
      {
        label: "Commit on a New Branch…",
        action: async () => (await newBranch()) && commit(),
        disabled: none,
      },
      "-",
      { label: "Take Back Last Commit…", action: undoCommit, disabled: !status.head?.canUndo },
    ]);
  });
  const composer = h(
    "div",
    { class: "git-composer" },
    messageEl,
    h("div", { class: "git-commit-row" }, commitButton, commitMore),
  );
  const listEl = h("div", { class: "git-list" });
  panelEl.classList.add("git-panel");
  panelEl.append(bar, notices, composer, listEl);

  chipEl.addEventListener("click", () => host.show());

  function moreMenu() {
    const page = status.remotes.find((remote) => remote.page)?.page;
    return [
      { label: "Versions…", action: () => versions(), disabled: !status.head },
      { label: "Branches…", action: branches },
      "-",
      status.remotes.length
        ? { label: "Get and Send Commits", action: sync }
        : { label: "Publish…", action: publish, disabled: !status.head },
      ...(page ? [{ label: "Open in Browser", action: () => window.open(page) }] : []),
      "-",
      {
        label: "Take Back Last Commit…",
        action: undoCommit,
        disabled: !status.head?.canUndo || Boolean(status.operation),
      },
      { label: "Repository Settings…", action: repositorySettings },
    ];
  }

  const notice = (text, ...buttons) =>
    h(
      "div",
      { class: "git-notice" },
      h("p", {}, ...[text].flat()),
      buttons.length > 0 && h("div", { class: "git-notice-actions" }, buttons),
    );

  const button = (label, onClick, style = "btn-outline") =>
    h("button", { type: "button", class: `${style} sm`, on: { click: onClick } }, label);

  function render() {
    const ready = isReady();
    const count = ready ? status.changes.length + status.more : 0;
    badgeEl.textContent = count > 999 ? "999+" : count || "";
    renderChip();

    bar.hidden = !ready;
    composer.hidden = !ready || Boolean(status.operation);
    if (!ready) {
      notices.replaceChildren();
      listEl.replaceChildren(placeholder());
    } else {
      renderBar();
      renderNotices();
      renderComposer();
      renderList();
    }
    renderBusy();

    const next = new Map(ready ? status.changes.map((change) => [change.abs, change.kind]) : []);
    const same = next.size === kinds.size && [...next].every(([path, k]) => kinds.get(path) === k);
    kinds = next;
    if (!same) host.changed();
  }

  /** What the panel says when there's no repository to show. */
  function placeholder() {
    if (!root()) return notice("Open a folder to keep its versions with Git.");
    if (!status) return h("div");
    switch (status.state) {
      case "none":
        return notice(
          "Keep every version of this project, so you can look back, undo, and share it.",
          button("Track with Git…", start, "btn-primary"),
        );
      case "no-git":
        return notice(
          [
            status.version
              ? `Git ${status.version} is too old: Galley needs 2.28 or newer. `
              : "Git isn't installed on this device. ",
            link(GIT_DOWNLOAD, "Get Git"),
          ],
          button("Check Again", refresh),
        );
      case "untrusted":
        return notice(
          [
            "This repository is set up to run programs of its own:",
            h(
              "ul",
              {},
              status.programs.slice(0, 6).map(({ what, value }) => {
                return h("li", { title: value }, what, value && h("code", {}, value));
              }),
              status.programs.length > 6 && h("li", {}, `and ${status.programs.length - 6} more`),
            ),
            "That's fine if it's yours. If someone sent it to you, make sure you trust them.",
          ],
          button("Allow", () => git("trust", root()).then(refresh)),
        );
      default:
        return notice(
          status.message,
          status.code === "ownership" &&
            button("Allow This Folder", () => git("trustOwner", root()).then(refresh)),
          button("Try Again", refresh),
        );
    }
  }

  function renderChip() {
    const ready = isReady();
    chipEl.hidden = !ready;
    if (!ready) return;
    const { behind, ahead, changes } = status;
    chipEl.replaceChildren(
      icon("branch"),
      h("span", { class: "git-chip-name" }, status.branch ?? "No branch"),
      ...(behind ? [h("span", { class: "git-count" }, `↓${behind}`)] : []),
      ...(ahead ? [h("span", { class: "git-count" }, `↑${ahead}`)] : []),
      ...(changes.length ? [h("span", { class: "git-dot" })] : []),
    );
    const parts = [
      changes.length ? plural(changes.length, "changed file") : "Everything is committed",
      behind && `${plural(behind, "commit")} to get`,
      ahead && `${plural(ahead, "commit")} to send`,
    ];
    chipEl.dataset.tip = parts.filter(Boolean).join(", ");
  }

  function renderBar() {
    branchButton.replaceChildren(
      icon("branch"),
      h("span", {}, status.branch ?? "No branch"),
      icon("chevron"),
    );
  }

  // The one button for the server, saying what pressing it will do.
  function syncLabel() {
    const { remotes, upstream, upstreamGone, behind, ahead, branch } = status;
    if (!remotes.length) {
      return ["upload", "Publish", "Put this project on GitHub or another server"];
    }
    if (branch && (!upstream || upstreamGone)) {
      return ["upload", "Publish", "Send this branch to the server"];
    }
    if (behind && ahead) {
      return ["sync", `Sync ↓${behind} ↑${ahead}`, "Get new commits, then send yours"];
    }
    if (behind) return ["sync", `Pull ↓${behind}`, "Get the new commits from the server"];
    if (ahead) return ["sync", `Push ↑${ahead}`, "Send your commits to the server"];
    return ["sync", "Sync", "Look for new commits on the server"];
  }

  function renderBusy() {
    const ready = isReady();
    panelEl.classList.toggle("is-busy", Boolean(busy));
    chipEl.classList.toggle("is-busy", Boolean(busy));
    if (!ready) return;
    commitButton.disabled = Boolean(busy) || !chosen().length;
    commitMore.disabled = Boolean(busy);
    if (busy) {
      syncButton.hidden = false;
      syncButton.disabled = !busy.cancel;
      syncButton.replaceChildren(icon("sync"), busy.text || "Working…");
      syncButton.title = busy.cancel ? "Press to cancel" : "";
      return;
    }
    const [symbol, label, title] = syncLabel();
    syncButton.disabled = false;
    syncButton.hidden = !status.head || Boolean(status.operation);
    syncButton.replaceChildren(icon(symbol), label);
    syncButton.title = title;
  }

  function renderNotices() {
    const { operation, media, branch, changes } = status;
    const shown = [];
    if (operation?.kind === "other") {
      shown.push(
        notice(
          "A rebase or cherry-pick from another program is in progress. Finish it there first.",
        ),
      );
    } else if (operation) {
      const open = changes.filter((change) => change.kind === "conflict").length;
      const undoing = operation.kind === "revert";
      shown.push(
        notice(
          open
            ? `${plural(open, "file")} changed on both sides. Decide what to keep in each, then finish.`
            : "Everything is decided.",
          !open && button(undoing ? "Finish" : "Finish Merge", finishMerge, "btn-primary"),
          button(undoing ? "Cancel" : "Cancel Merge", abortMerge),
        ),
      );
    } else if (!branch) {
      shown.push(
        notice(
          "This is an older version, not on any branch. Make a branch to keep what you commit here.",
          button("New Branch…", () => newBranch()),
          button("Branches…", branches),
        ),
      );
    }
    if (media.mode === "lfs" && !media.installed) {
      shown.push(
        notice([
          "This project keeps its media in Git LFS, which isn't installed here, so images may be missing. ",
          link(LFS_DOWNLOAD, "Get Git LFS"),
        ]),
      );
    } else if (media.missing) {
      shown.push(
        notice(
          `${plural(media.missing, "media file")} ${media.missing === 1 ? "hasn't" : "haven't"} been downloaded yet.`,
          button("Download", downloadMedia),
        ),
      );
    }
    notices.replaceChildren(...shown);
  }

  function renderComposer() {
    const draft = drafts.get(root()) ?? "";
    if (messageEl.value !== draft) messageEl.value = draft;
    const changes = chosen();
    messageEl.placeholder = changes.length
      ? (hint ?? suggestMessage(changes))
      : "What did you change?";
    const all = changes.length === status.changes.length;
    commitButton.textContent = !changes.length
      ? "Commit"
      : all
        ? `Commit ${plural(changes.length, "file")}`
        : `Commit ${changes.length} of ${plural(status.changes.length, "file")}`;
  }

  function changeRow(change) {
    const { path, rel, kind } = change;
    const merging = Boolean(status.operation);
    const box =
      !merging &&
      h("input", {
        type: "checkbox",
        checked: !left().has(path),
        "aria-label": `Commit ${rel}`,
      });
    if (box) {
      box.addEventListener("change", () => {
        if (box.checked) left().delete(path);
        else left().add(path);
        renderComposer();
        renderHeader();
        renderBusy();
      });
    }
    const slash = rel.lastIndexOf("/");
    const open = () => (kind === "conflict" ? settle(change) : versions({ file: path }));
    const row = h(
      "div",
      { class: `git-change is-${kind}` },
      box,
      h(
        "button",
        {
          type: "button",
          class: "git-file",
          title: `${rel}\n${kind === "conflict" ? "Decide what to keep" : "See what changed"}`,
          on: { click: open },
        },
        h("span", { class: "git-name" }, rel.slice(slash + 1)),
        slash > 0 && h("span", { class: "git-dir" }, rel.slice(0, slash)),
      ),
      kind === "conflict"
        ? button("Decide…", open)
        : !merging &&
            iconButton("undo", kind === "new" ? "Move to trash" : "Discard", () =>
              discard([change]),
            ),
      h("span", { class: `git-kind is-${kind}`, title: KIND_NAMES[kind] }, KIND_LETTERS[kind]),
    );
    row.addEventListener("contextmenu", (e) => {
      const canOpen = kind !== "deleted" && rel.endsWith(".typ");
      showContextMenu(e, [
        { label: kind === "conflict" ? "Decide…" : "See What Changed", action: open },
        { label: "Open", action: () => host.openFile(change.abs), disabled: !canOpen },
        {
          label: "Show in File Manager",
          action: () => reveal(change.abs),
          disabled: kind === "deleted",
        },
        "-",
        {
          label: "Leave Out of Git",
          action: () => run("", () => git("ignore", root(), { path })),
          disabled: !change.untracked,
        },
        {
          label: kind === "new" ? "Move to Trash…" : "Discard Changes…",
          action: () => discard([change]),
          disabled: merging,
        },
      ]);
    });
    return row;
  }

  let allBox = null;
  function renderHeader() {
    if (!allBox) return;
    const count = chosen().length;
    allBox.checked = count === status.changes.length;
    allBox.indeterminate = count > 0 && count < status.changes.length;
  }

  function renderList() {
    const { changes, more, media, operation } = status;
    const rows = [];
    allBox = null;
    if (changes.length) {
      if (!operation) {
        allBox = h("input", { type: "checkbox", "aria-label": "Commit all changes" });
        allBox.addEventListener("change", () => {
          for (const { path } of changes) {
            if (allBox.checked) left().delete(path);
            else left().add(path);
          }
          render();
        });
      }
      rows.push(
        h(
          "div",
          { class: "git-heading" },
          allBox,
          h("span", {}, "Changes"),
          !operation && iconButton("undo", "Discard all", () => discard(changes)),
        ),
        ...changes.slice(0, MAX_ROWS).map(changeRow),
      );
      const hidden = changes.length - MAX_ROWS + more;
      if (hidden > 0)
        rows.push(h("p", { class: "git-note" }, `and ${plural(hidden, "more file")}`));
    } else if (status.head && !operation) {
      rows.push(h("p", { class: "git-note" }, "Nothing changed since the last commit."));
    }
    if (media.localOnly) {
      rows.push(
        h(
          "p",
          { class: "git-note" },
          `${plural(media.localOnly, "media file")} only on this device. `,
          h(
            "button",
            { type: "button", class: "link-button", on: { click: repositorySettings } },
            "Change…",
          ),
        ),
      );
    }
    if (recent.length) {
      rows.push(
        h(
          "div",
          { class: "git-heading" },
          h("span", {}, "Versions"),
          h(
            "button",
            { type: "button", class: "link-button", on: { click: () => versions() } },
            "See all",
          ),
        ),
        ...recent.map((commit) =>
          h(
            "button",
            {
              type: "button",
              class: `git-version${commit.unsent ? " is-unsent" : ""}`,
              title: `${commit.subject}\n${commit.author}${commit.unsent ? "\nNot on the server yet" : ""}`,
              on: { click: () => versions({ oid: commit.oid }) },
            },
            h("span", { class: "git-name" }, commit.subject || "No message"),
            commit.tags.length > 0 && icon("tag"),
            h("span", { class: "git-time" }, timeAgo(commit.at)),
          ),
        ),
      );
    }
    const top = listEl.scrollTop;
    listEl.replaceChildren(...rows);
    listEl.scrollTop = top;
    renderHeader();
  }

  render();

  return {
    refresh,
    refreshSoon,
    /** A different project is open (or none): forgets the last one, and looks. */
    async projectChanged() {
      status = null;
      recent = [];
      hint = null;
      lastFetch = 0;
      messageEl.value = drafts.get(root()) ?? "";
      render();
      await refresh();
      fetchQuietly();
    },
    /** How `path` differs from the last commit: "new", "edited", …, or undefined. */
    kindOf: (path) => kinds.get(path),
    /** Whether the project has versions to show. */
    get tracked() {
      return isReady() && status.head !== null;
    },
    /** Whether the project is kept with Git, with or without versions yet. */
    get ready() {
      return isReady();
    },
    /** Whether there are versions to look at. */
    get hasVersions() {
      return isReady() && Boolean(status.head);
    },
    /** Whether there's a server to sync with. */
    get shared() {
      return isReady() && status.remotes.length > 0;
    },
    saveAndSync,
    versions,
    /** Shows the versions of a file (its full path). */
    fileVersions(path) {
      const rel = path.slice(root().length).replace(/\\/g, "/").replace(/^\//, "");
      return versions({ only: status.prefix + rel });
    },
    /** Puts the cursor in the message, ready to commit. */
    focus() {
      if (!dialogOpen() && !composer.hidden) messageEl.focus();
    },
  };
}
