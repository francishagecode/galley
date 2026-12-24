// Git for the open project: everything the Git panel, the versions window and
// their dialogs do, on top of the system's `git`. Nothing here needs Electron;
// main.js passes in the trash, the network and the saved sign-ins.
//
// Paths of changed files are as Git gives them: from the repository's top
// folder, with forward slashes. The project may be a folder inside the
// repository; `rel` then says where the file is from there.
import { readFileSync, writeFileSync } from "node:fs";
import { access, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isMedia, isPointer, MEDIA_MODES, writeMode, writtenMode } from "./git-media.js";
import { explain, findGit, gitEnv, GitError, progressReader, redact, run } from "./git-run.js";
import { findPrograms, isPlainAddress } from "./git-trust.js";

const MAX_CHANGES = 3000;
const MAX_TEXT = 2 * 1024 * 1024;
const GITHUB = "github.com";

const DEFAULT_IGNORE = `# Left behind by the system and by editors
.DS_Store
Thumbs.db
*~
.*.swp
`;

const isSha = (rev) => /^[0-9a-f]{40,64}$/.test(rev);
const lines = (buffer) => buffer.toString("utf8").split("\n").filter(Boolean);
const fields = (buffer) => buffer.toString("utf8").split("\0").filter(Boolean);
const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );

/** The server and account part of a repository's address, or null for a folder. */
export function parseAddress(url) {
  const web = /^(https?):\/\/(?:[^/@]*@)?([^/]+)\/(.*)$/i.exec(url);
  if (web) {
    const host = web[2].toLowerCase();
    return { kind: "https", host, origin: `${web[1].toLowerCase()}://${host}`, path: web[3] };
  }
  const ssh =
    /^ssh:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.*)$/i.exec(url) ??
    (/^[a-z]:[\\/]/i.test(url) ? null : /^(?:[^/@:]+@)?([^/:]+):(?!\/\/)(.*)$/.exec(url));
  if (ssh) return { kind: "ssh", host: ssh[1].toLowerCase(), origin: null, path: ssh[2] };
  return null;
}

/** An address as typed → one Git takes: `owner/name` is a GitHub repository. */
export function normalizeAddress(text) {
  let url = String(text ?? "").trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(url) && !url.startsWith(".")) url = `https://${GITHUB}/${url}.git`;
  // A page of the repository copied from the browser.
  const page = /^(https:\/\/(?:www\.)?github\.com\/[^/]+\/[^/?#]+)(?:[/?#].*)?$/i.exec(url);
  if (page) url = page[1].replace(/^https:\/\/www\./i, "https://").replace(/(\.git)?$/, ".git");
  if (!isPlainAddress(url))
    throw new GitError("bad-url", "That isn't the address of a repository.");
  return url;
}

/** The web page of a repository, when its server is one that has such pages. */
function webPage(url) {
  const address = parseAddress(url);
  if (!address || !/(^|\.)(github|gitlab|bitbucket|codeberg)\./.test(address.host)) return null;
  return `https://${address.host}/${address.path.replace(/^\/|(\.git)?\/*$/g, "")}`;
}

/** A line for .gitignore that matches exactly the file at `rel`. */
const ignoreLine = (rel) => `/${rel.replace(/[\\*?[\]!#]/g, "\\$&").replace(/ $/, "\\ ")}`;

export class GitService {
  /**
   * `stateFile` keeps which repositories were allowed to run their own
   * programs, and which have been synced. `accounts` has the saved sign-ins:
   * `get(host)`, `set(host, account)`, `remove(host)` and `list()`. `trash(path)`
   * moves a file to the system's trash, and `fetch` is the web's.
   */
  constructor({ stateFile, accounts, trash, fetch, onProgress = () => {} }) {
    this.stateFile = stateFile;
    this.accounts = accounts;
    this.trash = trash;
    this.fetch = fetch;
    this.onProgress = onProgress;
    this.tool = null;
    this.working = Promise.resolve();
    this.cancelling = null;
    this.background = null; // the fetch running on its own: { controller, done }
    this.state = { trusted: [], synced: [] };
    try {
      Object.assign(this.state, JSON.parse(readFileSync(stateFile, "utf8")));
    } catch {
      // Nothing saved yet.
    }
  }

  #remember(list, gitDir) {
    if (this.state[list].includes(gitDir)) return;
    this.state[list].push(gitDir);
    try {
      writeFileSync(this.stateFile, JSON.stringify(this.state, null, 1));
    } catch (e) {
      console.warn("saving Git state failed:", e);
    }
  }

  // --- Running Git ----------------------------------------------------------

  async #findTool() {
    // Looked for again while it's missing, so installing it doesn't take a restart.
    if (!this.tool?.bin || !this.tool.lfs) this.tool = await findGit();
    return this.tool;
  }

  /**
   * Runs Git in `root`; rejects with a GitError unless its exit code is in
   * `ok`. Without a `root` it runs in the home folder: never wherever Galley was
   * started, which may be a repository with settings of its own.
   */
  async #git(root, args, { ok = [0], env, info, ...options } = {}) {
    const { bin } = this.tool ?? (await this.#findTool());
    if (!bin) throw new GitError("no-git", "Git isn't installed on this computer.");
    const cwd = root ?? os.homedir();
    const result = await run(bin, args, { cwd, env: gitEnv(env), ...options });
    if (!ok.includes(result.code)) throw explain(result, info);
    return result;
  }

  /** For looking only: takes no locks, so it never gets in another Git's way. */
  #read(root, args, options = {}) {
    return this.#git(root, args, {
      ...options,
      env: { GIT_OPTIONAL_LOCKS: "0", ...options.env },
    });
  }

  /** A command on `specs` (paths from `root`), taken literally and however many. */
  #onPaths(root, args, specs, options = {}) {
    return this.#git(
      root,
      ["--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"],
      { ...options, input: specs.map((spec) => `${spec}\0`).join("") },
    );
  }

  /** One change at a time: `fn` starts once the one before it is done. */
  #exclusive(fn) {
    const next = this.working.then(fn);
    this.working = next.catch(() => {});
    return next;
  }

  /** Stops the clone, fetch or push that's running. */
  cancel() {
    this.cancelling?.abort();
  }

  /**
   * Runs a command that talks to the server at `url`, signed in there if
   * there's an account for it, reporting its progress.
   */
  async #online(root, url, args, { background = false, trustHost = false, ...options } = {}) {
    const address = parseAddress(url);
    const config = [];
    const env = { GIT_HTTP_LOW_SPEED_LIMIT: "100", GIT_HTTP_LOW_SPEED_TIME: "60" };
    const account = address?.kind === "https" ? await this.accounts.get(address.host) : null;
    if (account) {
      // Only for this server, whatever addresses Git ends up at, and through
      // the environment, so the password isn't in the list of processes.
      const key = `credential.${address.origin}.helper`;
      const helper =
        '!f() { test "$1" = get && printf "username=%s\\npassword=%s\\n" "$GALLEY_GIT_USER" "$GALLEY_GIT_SECRET"; }; f';
      config.push("-c", `${key}=`, "-c", `${key}=${helper}`);
      env.GALLEY_GIT_USER = account.username;
      env.GALLEY_GIT_SECRET = account.secret;
    }
    if (background) env.GCM_INTERACTIVE = "never";
    if (address?.kind === "ssh" && !process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH) {
      const own = root && (await this.#read(root, ["config", "core.sshCommand"], { ok: [0, 1] }));
      if (!own?.stdout.length) {
        const flags = [
          background && "-o BatchMode=yes",
          // Takes a server not seen before, never one that changed.
          trustHost && "-o StrictHostKeyChecking=accept-new",
        ].filter(Boolean);
        if (flags.length) env.GIT_SSH_COMMAND = `ssh ${flags.join(" ")}`;
      }
    }
    // What was asked for goes ahead of a fetch in the background.
    this.background?.controller.abort();
    await this.background?.done;
    const controller = new AbortController();
    const running = this.#git(root, [...config, ...args], {
      ...options,
      env,
      signal: controller.signal,
      onStderr: background ? undefined : progressReader(this.onProgress),
      info: { host: address?.host, signedInAs: account?.username ?? null },
    });
    const slot = { controller, done: running.catch(() => {}) };
    if (background) this.background = slot;
    else this.cancelling = controller;
    try {
      return await running;
    } finally {
      if (this.cancelling === controller) this.cancelling = null;
      if (this.background === slot) this.background = null;
    }
  }

  // --- Looking at the repository --------------------------------------------

  /** The repository `root` is in: `{ top, gitDir, prefix }`, or null. */
  async #repo(root) {
    const result = await this.#read(
      root,
      ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--show-prefix"],
      { ok: [0, 128] },
    );
    if (result.code) {
      if (/not a git repository|must be run in a work tree/.test(result.stderr)) return null;
      throw explain(result);
    }
    const [top, gitDir, prefix = ""] = result.stdout.toString("utf8").split("\n");
    return { top: path.resolve(top), gitDir: path.resolve(gitDir), prefix };
  }

  /** `#repo`, for changing it: there has to be one, and it has to be allowed. */
  async #open(root) {
    const repo = await this.#repo(root);
    if (!repo) throw new GitError("no-repo", "This project isn't tracked with Git.");
    if ((await this.#programs(root, repo)).length) {
      throw new GitError("untrusted", "Allow Git in this project first.");
    }
    return repo;
  }

  async #programs(root, { gitDir }) {
    if (this.state.trusted.includes(gitDir)) return [];
    const { stdout } = await this.#read(root, ["config", "--list", "--show-scope", "-z"]);
    const hooks = path.resolve(
      root,
      lines((await this.#read(root, ["rev-parse", "--git-path", "hooks"])).stdout)[0],
    );
    return findPrograms(stdout.toString("utf8"), hooks);
  }

  /** Lets the repository's own hooks and filters run from here on. */
  async trust(root) {
    const repo = await this.#repo(root);
    if (repo) this.#remember("trusted", repo.gitDir);
  }

  /** Lets Git work in a folder that belongs to another user. */
  async trustOwner(root) {
    const result = await this.#read(root, ["rev-parse", "--show-toplevel"], { ok: [0, 128] });
    const top = /dubious ownership in repository at '(.+)'/.exec(result.stderr)?.[1];
    if (top) await this.#git(root, ["config", "--global", "--add", "safe.directory", top]);
  }

  /** `file` (from the top folder) as a path from the project's folder. */
  #spec({ prefix }, file) {
    return prefix ? path.posix.relative(prefix, file) || "." : file;
  }

  /**
   * How the project stands. `state` is "no-git", "none" (not in a repository),
   * "untrusted" (with `programs`), "blocked" (with `message`), or "ready" with
   * the rest: the branch, the changes, the remote and how media is kept.
   */
  async status(root) {
    const tool = await this.#findTool();
    if (!tool.bin) return { state: "no-git", version: tool.version };
    let repo;
    try {
      repo = await this.#repo(root);
      if (!repo) return { state: "none", lfs: tool.lfs };
      const programs = await this.#programs(root, repo);
      if (programs.length) return { state: "untrusted", programs, gitDir: repo.gitDir };
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      return { state: "blocked", code: e.code, message: e.message, detail: e.detail };
    }

    const operation = await this.#operation(repo);
    // While merging, everything has to be settled, not just this folder.
    const scope = repo.prefix && !operation ? ["--", "."] : [];
    const [status, remotes, head, media] = await Promise.all([
      this.#read(root, [
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
        ...scope,
      ]),
      this.#remotes(root),
      this.#head(root),
      this.#media(root, tool),
    ]);
    const parsed = this.#parseStatus(status.stdout.toString("utf8"), root, repo);
    await Promise.all(
      parsed.changes.map(async (change) => {
        if (change.kind === "deleted") return;
        const info = await stat(change.abs).catch(() => null);
        change.size = info?.size ?? 0;
        change.modified = info?.mtimeMs ?? 0;
      }),
    );
    return {
      state: "ready",
      ...repo,
      ...parsed,
      operation,
      remotes,
      head,
      media,
      synced: this.state.synced.includes(repo.gitDir),
    };
  }

  #parseStatus(text, root, repo) {
    const out = {
      branch: null,
      unborn: false,
      upstream: null,
      upstreamGone: false,
      ahead: 0,
      behind: 0,
      changes: [],
      more: 0,
    };
    const add = (file, kind, extra = {}) => {
      if (out.changes.length >= MAX_CHANGES) {
        out.more++;
        return;
      }
      const rel = this.#spec(repo, file);
      const abs = path.resolve(root, rel);
      out.changes.push({ path: file, rel, abs, kind, media: isMedia(file), ...extra });
    };
    const parts = text.split("\0");
    let counted = false;
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      const rest = (n) => entry.split(" ").slice(n).join(" ");
      if (entry.startsWith("# branch.oid ")) out.unborn = rest(2) === "(initial)";
      else if (entry.startsWith("# branch.head ")) {
        out.branch = rest(2) === "(detached)" ? null : rest(2);
      } else if (entry.startsWith("# branch.upstream ")) out.upstream = rest(2);
      else if (entry.startsWith("# branch.ab ")) {
        const [, ahead, behind] = /\+(\d+) -(\d+)/.exec(entry);
        out.ahead = Number(ahead);
        out.behind = Number(behind);
        counted = true;
      } else if (entry.startsWith("1 ")) {
        const [x, y] = entry.slice(2, 4);
        // Added, then deleted before it was ever committed: nothing to show.
        if (x === "A" && y === "D") continue;
        const kind = y === "D" || (x === "D" && y === ".") ? "deleted" : null;
        add(rest(8), kind ?? (x === "A" || y === "A" ? "new" : "edited"), { staged: x !== "." });
      } else if (entry.startsWith("2 ")) {
        add(rest(9), "renamed", { from: parts[++i], staged: true });
      } else if (entry.startsWith("u ")) {
        add(rest(10), "conflict", { conflict: entry.slice(2, 4) });
      } else if (entry.startsWith("? ") && !entry.endsWith("/")) {
        add(entry.slice(2), "new", { untracked: true });
      }
    }
    out.upstreamGone = Boolean(out.upstream) && !counted && !out.unborn;
    return out;
  }

  /** What Git is in the middle of: "merge", "revert", "other", or null. */
  async #operation({ gitDir }) {
    const has = (name) => exists(path.join(gitDir, name));
    for (const name of ["rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"]) {
      if (await has(name)) return { kind: "other" };
    }
    for (const [kind, name] of [
      ["merge", "MERGE_HEAD"],
      ["revert", "REVERT_HEAD"],
    ]) {
      if (!(await has(name))) continue;
      const message = await readFile(path.join(gitDir, "MERGE_MSG"), "utf8").catch(() => "");
      return { kind, title: message.split("\n")[0] };
    }
    return null;
  }

  async #remotes(root) {
    const { stdout } = await this.#read(
      root,
      ["config", "--get-regexp", "-z", "^remote\\..*\\.url$"],
      { ok: [0, 1] },
    );
    return fields(stdout).map((entry) => {
      const [key, url] = entry.split("\n");
      const address = parseAddress(url);
      return {
        name: key.slice("remote.".length, -".url".length),
        url: redact(url),
        host: address?.host ?? null,
        page: webPage(url),
      };
    });
  }

  /** The commit the project is at, and whether it can still be taken back. */
  async #head(root) {
    const { code, stdout } = await this.#read(
      root,
      ["log", "-1", "--format=%H%x00%P%x00%s%x00%at"],
      { ok: [0, 128] },
    );
    if (code) return null;
    const [oid, parents, subject, at] = stdout.toString("utf8").trimEnd().split("\0");
    const unsent = await this.#read(root, ["rev-list", "-1", "HEAD", "--not", "--remotes"]);
    const single = parents.split(" ").filter(Boolean).length === 1;
    return {
      oid,
      subject,
      at: Number(at) * 1000,
      canUndo: single && lines(unsent.stdout)[0] === oid,
    };
  }

  // --- Media ------------------------------------------------------------------

  /**
   * How media is kept: `mode`, whether Git LFS is `installed`, how many LFS
   * files still have to be downloaded (`missing`), and how many images are
   * only on this computer (`localOnly`).
   */
  async #media(root, tool = this.tool) {
    let mode = await writtenMode(root);
    if (!mode) {
      const { stdout } = await this.#read(root, ["check-attr", "-z", "filter", "--", "image.png"]);
      mode = fields(stdout)[2] === "lfs" ? "lfs" : "git";
    }
    const pointers = await this.#pointers(root);
    let localOnly = 0;
    if (mode === "local") {
      const { stdout } = await this.#read(root, [
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "-z",
      ]);
      localOnly = fields(stdout).filter(isMedia).length;
    }
    return { mode, installed: tool.lfs, missing: pointers.length, localOnly };
  }

  /** The LFS files here that are still pointers to what they stand for. */
  async #pointers(root) {
    const { stdout } = await this.#read(root, ["ls-files", "-z", "--", ":(attr:filter=lfs)"]);
    const files = [...new Set(fields(stdout))];
    const found = [];
    for (const file of files) {
      const full = path.join(root, file);
      const info = await stat(full).catch(() => null);
      if (info?.isFile() && (await isPointer(full, info.size))) found.push(file);
    }
    return found;
  }

  async #setUpLfs(root) {
    const tool = await this.#findTool();
    if (!tool.lfs) throw new GitError("no-lfs", "Git LFS isn't installed on this computer.");
    await this.#git(root, ["lfs", "install", "--local"]);
  }

  /** Downloads the LFS files that are still pointers. */
  downloadMedia(root) {
    return this.#exclusive(async () => {
      await this.#open(root);
      await this.#downloadMedia(root);
    });
  }

  async #downloadMedia(root) {
    await this.#setUpLfs(root);
    const [remote] = await this.#remoteUrls(root);
    await this.#online(root, remote?.url ?? "", ["lfs", "pull"]);
  }

  /**
   * Changes how media is kept from here on ("git", "lfs" or "local"), and
   * converts what's already in the repository, as changes to commit. Files that
   * are in the repository stay in it with "local": taking them out would delete
   * them for everyone else, and here on the next switch to an older version.
   */
  setMedia(root, { mode, alsoLfs = [] }) {
    if (!MEDIA_MODES.includes(mode)) throw new GitError("failed", "Unknown media option.");
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      if (mode === "lfs") await this.#setUpLfs(root);
      // The repository is about to hold the files themselves again.
      else if ((await this.#pointers(root)).length) await this.#downloadMedia(root);
      const list = async (...args) =>
        fields((await this.#read(root, ["ls-files", "-z", ...args])).stdout);
      const inLfs = new Set(await list("--", ":(attr:filter=lfs)"));
      const changed = await writeMode(root, mode, alsoLfs);
      const files = new Set(await list());
      // Git goes by the rules it has staged when the file with them is gone.
      const rules = ".gitattributes";
      if (changed.includes(rules) && (files.has(rules) || (await exists(path.join(root, rules))))) {
        await this.#onPaths(root, ["add", "--all"], [rules]);
      }
      const extra = new Set(alsoLfs.map((file) => path.extname(file).toLowerCase()));
      const tracked = [];
      for (const file of files) {
        const type = path.extname(file).toLowerCase();
        const affected = isMedia(file) || inLfs.has(file) || extra.has(type);
        if (affected && (await exists(path.join(root, file)))) tracked.push(file);
      }
      if (mode !== "local" && tracked.length) {
        await this.#onPaths(root, ["add", "--renormalize"], tracked);
      }
      return { tracked: tracked.length };
    });
  }

  // --- Starting ---------------------------------------------------------------

  /** Whether `folder` is inside a repository already. */
  async isTracked(folder) {
    const tool = await this.#findTool();
    if (!tool.bin) return false;
    return (await this.#repo(folder).catch(() => null)) !== null;
  }

  /** What's here to work with: `{ git, lfs, identity }`. */
  async tools() {
    const tool = await this.#findTool();
    return {
      git: Boolean(tool.bin),
      version: tool.version,
      lfs: tool.lfs,
      identity: tool.bin ? await this.identity() : null,
    };
  }

  /**
   * Starts tracking `root`, with its media kept as `media` says, and commits
   * what's there as `message` (if commits can be signed with a name).
   */
  init(root, { media = "git", message } = {}) {
    return this.#exclusive(async () => {
      await this.#findTool();
      if (await this.#repo(root)) throw new GitError("exists", "This is a Git project already.");
      const wanted = await this.#read(root, ["config", "init.defaultBranch"], { ok: [0, 1] });
      const branch = wanted.stdout.toString("utf8").trim() || "main";
      await this.#git(root, ["init", "--quiet", `--initial-branch=${branch}`]);
      const ignore = path.join(root, ".gitignore");
      if (!(await exists(ignore))) await writeFile(ignore, DEFAULT_IGNORE);
      if (media === "lfs") await this.#setUpLfs(root);
      await writeMode(root, media);
      // Set up here just now, so whatever would run came from this computer.
      this.#remember("trusted", (await this.#repo(root)).gitDir);
      if (!message || !(await this.#hasIdentity(root))) return { committed: false };
      await this.#git(root, ["add", "--all"]);
      await this.#git(root, ["commit", "--quiet", "--allow-empty", "--file=-"], { input: message });
      return { committed: true };
    });
  }

  /** Copies the repository at `url` into `<parent>/<name>`; resolves to the folder. */
  clone({ url: typed, parent, name, trustHost }) {
    return this.#exclusive(async () => {
      const url = normalizeAddress(typed);
      name = String(name ?? "").trim();
      if (!name || /[\\/]/.test(name) || name === "." || name === "..") {
        throw new GitError("bad-name", "Choose a name without slashes.");
      }
      const dir = path.join(parent, name);
      const there = await readdir(dir).catch((e) => (e.code === "ENOENT" ? [] : null));
      if (there === null || there.length) {
        throw new GitError("exists", `“${name}” already exists there.`);
      }
      await mkdir(parent, { recursive: true });
      await this.#findTool();
      await this.#online(undefined, url, ["clone", "--progress", "--", url, dir], { trustHost });
      this.#remember("synced", (await this.#repo(dir)).gitDir);
      // Without `git lfs install` having been run, the media came as pointers.
      // The project opens without it if it can't be had, with a way to retry.
      if (this.tool.lfs && (await this.#pointers(dir)).length) {
        await this.#downloadMedia(dir).catch((e) => console.warn("downloading media failed:", e));
      }
      return dir;
    });
  }

  // --- Who commits --------------------------------------------------------------

  /** The name and address on new commits, from Git's own settings. */
  async identity(root) {
    const get = async (key) => {
      const { stdout } = await this.#read(root, ["config", key], { ok: [0, 1] });
      return stdout.toString("utf8").trim();
    };
    await this.#findTool();
    return { name: await get("user.name"), email: await get("user.email") };
  }

  async #hasIdentity(root) {
    const { name, email } = await this.identity(root);
    return Boolean(
      (name || process.env.GIT_AUTHOR_NAME) && (email || process.env.GIT_AUTHOR_EMAIL),
    );
  }

  /** Saves it for all of this user's repositories. */
  async setIdentity({ name, email }) {
    name = String(name ?? "").trim();
    email = String(email ?? "").trim();
    if (!name) throw new GitError("bad-name", "Enter your name.");
    if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) {
      throw new GitError("bad-name", "Enter an email address.");
    }
    await this.#findTool();
    await this.#git(undefined, ["config", "--global", "user.name", name]);
    await this.#git(undefined, ["config", "--global", "user.email", email]);
  }

  // --- Committing ---------------------------------------------------------------

  /** Commits the changes to `paths`, as they are on disk, and nothing else. */
  commit(root, { paths, message }) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      if (!(await this.#hasIdentity(root))) {
        throw new GitError("identity", "Git needs a name and an email address for your commits.");
      }
      const { changes } = await this.#changes(root, repo);
      const wanted = new Set(paths);
      const chosen = changes.filter((change) => wanted.has(change.path));
      if (!chosen.length) throw new GitError("empty", "There's nothing to commit.");
      const spec = (file) => this.#spec(repo, file);
      // A file whose deletion is staged is in neither place `add` looks.
      const toAdd = chosen.filter((c) => c.kind !== "deleted" || !c.staged).map((c) => c.path);
      if (toAdd.length) await this.#onPaths(root, ["add", "--all"], toAdd.map(spec));
      const all = chosen.flatMap((c) => (c.from ? [c.from, c.path] : [c.path]));
      // The message goes by argument, as the paths take up the input.
      await this.#onPaths(
        root,
        ["commit", "--quiet", "--only", `--message=${message}`],
        all.map(spec),
      );
      return this.#head(root);
    });
  }

  async #changes(root, repo) {
    const { stdout } = await this.#read(root, [
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=all",
    ]);
    return this.#parseStatus(stdout.toString("utf8"), root, repo);
  }

  /** Takes back the last commit, leaving its changes to commit again. */
  undoCommit(root) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      const head = await this.#head(root);
      if (!head?.canUndo) {
        throw new GitError("failed", "That commit can't be taken back any more.");
      }
      const { stdout } = await this.#read(root, ["log", "-1", "--format=%B"]);
      await this.#git(root, ["reset", "--quiet", "--mixed", "HEAD~1"]);
      return { message: stdout.toString("utf8").trim() };
    });
  }

  /** Puts files back as last committed. New files go to the trash. */
  discard(root, { paths }) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      const { changes, unborn } = await this.#changes(root, repo);
      const wanted = new Set(paths);
      const spec = (file) => this.#spec(repo, file);
      const restore = [];
      for (const change of changes.filter((c) => wanted.has(c.path))) {
        if (change.kind === "new") {
          await this.trash(change.abs);
          if (!change.untracked) {
            await this.#onPaths(root, ["rm", "--cached", "--quiet"], [spec(change.path)]);
          }
        } else if (!unborn) {
          restore.push(...[change.from, change.path].filter(Boolean).map(spec));
        }
      }
      if (restore.length) {
        await this.#onPaths(root, ["restore", "--source=HEAD", "--staged", "--worktree"], restore);
      }
    });
  }

  /** Leaves a new file out of Git, on this computer only. */
  ignore(root, { path: file }) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      const rel = this.#spec(repo, file);
      if (rel.startsWith("..")) throw new GitError("failed", "That file isn't in the project.");
      const target = path.join(root, ".gitignore");
      const text = await readFile(target, "utf8").catch(() => "");
      const gap = text && !text.endsWith("\n") ? "\n" : "";
      await writeFile(target, `${text}${gap}${ignoreLine(rel)}\n`);
    });
  }

  // --- Looking back ---------------------------------------------------------------

  /** Commits, newest first; with `file` (from the top folder), those that changed it. */
  async log(root, { skip = 0, limit = 50, file = null } = {}) {
    const repo = await this.#open(root);
    const scope = file
      ? ["--follow", "--", this.#spec(repo, file)]
      : repo.prefix
        ? ["--", "."]
        : [];
    const { code, stdout } = await this.#read(
      root,
      [
        ...(file ? ["--literal-pathspecs"] : []),
        "log",
        "-z",
        "--decorate=full",
        "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1f%b",
        `--skip=${Number(skip) || 0}`,
        `--max-count=${(Number(limit) || 50) + 1}`,
        ...scope,
      ],
      { ok: [0, 128] },
    );
    if (code) return { commits: [], more: false }; // nothing committed yet
    const unsent = new Set(
      (await this.#remotes(root)).length
        ? lines(
            (await this.#read(root, ["rev-list", "--max-count=1000", "HEAD", "--not", "--remotes"]))
              .stdout,
          )
        : [],
    );
    const commits = fields(stdout).map((entry) => {
      const [oid, parents, author, email, at, refs, subject, body] = entry.split("\x1f");
      return {
        oid,
        parents: parents.split(" ").filter(Boolean),
        author,
        email,
        at: Number(at) * 1000,
        ...parseRefs(refs),
        subject,
        body: body.trim(),
        unsent: unsent.has(oid),
      };
    });
    return { commits: commits.slice(0, limit), more: commits.length > limit };
  }

  /** The files a commit changed (compared to its first parent). */
  async commitFiles(root, { oid }) {
    if (!isSha(oid)) throw new GitError("failed", "Unknown version.");
    await this.#open(root);
    const parent = await this.#parent(root, oid);
    const { stdout } = await this.#read(root, [
      "diff-tree",
      "-r",
      "-z",
      "-M",
      "--name-status",
      "--no-commit-id",
      ...(parent ? [parent, oid] : ["--root", oid]),
    ]);
    const parts = fields(stdout);
    const files = [];
    for (let i = 0; i < parts.length; ) {
      const letter = parts[i++][0];
      const from = letter === "R" || letter === "C" ? parts[i++] : undefined;
      const file = parts[i++];
      const kind = { A: "new", D: "deleted", R: "renamed", C: "new" }[letter] ?? "edited";
      files.push({ path: file, from, kind, media: isMedia(file) });
    }
    return files;
  }

  async #parent(root, oid) {
    const { code, stdout } = await this.#read(
      root,
      ["rev-parse", "--verify", "--quiet", `${oid}^1`],
      { ok: [0, 1, 128] },
    );
    return code ? null : stdout.toString("utf8").trim();
  }

  /**
   * How a file changed: in the commit `oid`, or since the last commit without
   * one. Resolves to `{ kind: "text", patch }`, `{ kind: "image", before, after }`
   * (revisions for `blob`, "disk" for the file as it is now, or null), or
   * `{ kind: "binary" | "large" | "same" }`.
   */
  async diff(root, { oid = null, path: file, from, kind, image }) {
    const repo = await this.#open(root);
    if (oid && !isSha(oid)) throw new GitError("failed", "Unknown version.");
    const base = oid ? await this.#parent(root, oid) : "HEAD";
    if (image) {
      return {
        kind: "image",
        before: kind === "new" || !base ? null : base,
        beforePath: from ?? file,
        after: kind === "deleted" ? null : (oid ?? "disk"),
      };
    }
    const spec = this.#spec(repo, file);
    if (!oid && kind === "new") {
      const full = path.resolve(root, spec);
      const info = await stat(full);
      if (info.size > MAX_TEXT) return { kind: "large" };
      const data = await readFile(full);
      if (data.includes(0)) return { kind: "binary" };
      const text = data.toString("utf8");
      if (!text) return { kind: "same" };
      const all = text.replace(/\n$/, "").split("\n");
      return {
        kind: "text",
        patch: `@@ -0,0 +1,${all.length} @@\n${all.map((line) => `+${line}`).join("\n")}\n`,
      };
    }
    const options = ["--no-ext-diff", "--no-textconv", "--no-color", "-M", "-U3"];
    const specs = ["--", ...(from ? [this.#spec(repo, from)] : []), spec];
    const revisions = !oid ? ["HEAD"] : base ? [base, oid] : ["--root", oid];
    const { stdout } = await this.#read(root, [
      "--literal-pathspecs",
      ...(oid ? ["diff-tree", "-r", "-p", "--no-commit-id"] : ["diff"]),
      ...options,
      ...revisions,
      ...specs,
    ]);
    if (stdout.length > MAX_TEXT) return { kind: "large" };
    const text = stdout.toString("utf8");
    const start = text.indexOf("\n@@ ");
    if (start >= 0) return { kind: "text", patch: text.slice(start + 1) };
    return { kind: /^Binary files /m.test(text) ? "binary" : "same" };
  }

  /**
   * A file's contents in a version: `{ id, data }`, or null. `rev` is a commit,
   * "HEAD", or ":2" and ":3" for the two sides of a conflict. `data()` reads it,
   * fetching it from LFS if that's where it is.
   */
  async blob(root, rev, file) {
    if (!isSha(rev) && !["HEAD", ":2", ":3"].includes(rev)) return null;
    await this.#open(root);
    const name = `${rev}:${file}`;
    const found = await this.#read(root, ["rev-parse", "--verify", "--quiet", name], {
      ok: [0, 1, 128],
    });
    if (found.code) return null;
    return {
      id: found.stdout.toString("utf8").trim(),
      data: async () => (await this.#read(root, ["cat-file", "--filters", name])).stdout,
    };
  }

  /**
   * Brings a file back as it was in the commit `oid`, as a change to commit.
   * With uncommitted changes in it, rejects with "dirty" unless `force`.
   */
  restoreFile(root, { oid, path: file, force = false }) {
    if (!isSha(oid)) throw new GitError("failed", "Unknown version.");
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      if (!force) await this.#checkUncommitted(root, repo, oid, [file]);
      await this.#onPaths(
        root,
        ["restore", `--source=${oid}`, "--worktree"],
        [this.#spec(repo, file)],
      );
    });
  }

  /** Brings the whole project back as it was in the commit `oid`, as changes to commit. */
  restoreAll(root, { oid }) {
    if (!isSha(oid)) throw new GitError("failed", "Unknown version.");
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      const { stdout } = await this.#read(root, [
        "ls-tree",
        "-r",
        "-z",
        "--name-only",
        "--full-name",
        oid,
      ]);
      const files = fields(stdout);
      await this.#checkUncommitted(root, repo, oid, files, { all: true });
      if (!files.length) throw new GitError("empty", "That version has nothing in this folder.");
      await this.#git(root, ["restore", `--source=${oid}`, "--worktree", "--", "."]);
    });
  }

  // `git restore` writes over anything in its way without a word: edits,
  // new files, and files kept out of Git.
  async #checkUncommitted(root, repo, oid, files, { all = false } = {}) {
    const { changes } = await this.#changes(root, repo);
    const wanted = new Set(files);
    const scope = (change) => !repo.prefix || !change.rel.startsWith("..");
    const inWay = changes
      .filter((c) => wanted.has(c.path) || (all && c.kind !== "new" && scope(c)))
      .map((c) => c.path);
    const { stdout } = await this.#read(root, ["ls-files", "-z", "--full-name", "--", ":/"]);
    const known = new Set([...fields(stdout), ...inWay]);
    for (const file of files) {
      if (!known.has(file) && (await exists(path.resolve(root, this.#spec(repo, file))))) {
        inWay.push(file);
      }
    }
    if (inWay.length) {
      throw new GitError("dirty", "That would replace changes you haven't committed.", {
        files: inWay,
      });
    }
  }

  /** Makes a commit that undoes the commit `oid`. */
  revert(root, { oid }) {
    if (!isSha(oid)) throw new GitError("failed", "Unknown version.");
    return this.#merging(root, ["revert", "--no-edit", oid], [`${oid}^`, oid]);
  }

  /** Gives a version a name: a tag, which is sent along with its commits. */
  tag(root, { oid, name }) {
    if (!isSha(oid)) throw new GitError("failed", "Unknown version.");
    return this.#exclusive(async () => {
      await this.#open(root);
      if (!(await this.#hasIdentity(root))) {
        throw new GitError("identity", "Git needs a name and an email address for this.");
      }
      const tag = await this.#refName(root, name, "tags");
      await this.#git(root, ["tag", "--annotate", `--message=${name}`, "--", tag, oid]);
    });
  }

  deleteTag(root, { name }) {
    return this.#exclusive(async () => {
      await this.#open(root);
      await this.#git(root, ["tag", "--delete", "--", name]);
    });
  }

  // --- Branches ---------------------------------------------------------------------

  /** `name` made fit for a branch or tag: spaces become hyphens. */
  async #refName(root, name, kind = "heads") {
    const ref = String(name ?? "")
      .trim()
      .replace(/\s+/g, "-");
    const check = await this.#read(root, ["check-ref-format", `refs/${kind}/${ref}`], {
      ok: [0, 1, 129],
    });
    if (check.code || !ref || ref.startsWith("-") || ref === "HEAD") {
      throw new GitError(
        "bad-name",
        "Use letters, numbers, hyphens and slashes, like “new-chapter”.",
      );
    }
    return ref;
  }

  /** Local branches, then those only on a server. */
  async branches(root) {
    await this.#open(root);
    const { stdout } = await this.#read(root, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(committerdate:unix)%00%(contents:subject)%00%(symref)",
      "refs/heads",
      "refs/remotes",
    ]);
    const local = [];
    const remote = [];
    for (const line of lines(stdout)) {
      const [ref, head, upstream, track, at, subject, symref] = line.split("\0");
      const info = { at: Number(at) * 1000, subject };
      if (ref.startsWith("refs/heads/")) {
        const name = ref.slice("refs/heads/".length);
        local.push({ name, current: head === "*", upstream: upstream || null, track, ...info });
      } else if (!symref) {
        const full = ref.slice("refs/remotes/".length);
        remote.push({ name: full.slice(full.indexOf("/") + 1), remote: full, ...info });
      }
    }
    const followed = new Set(local.map((branch) => branch.upstream));
    const names = new Set(local.map((branch) => branch.name));
    return {
      local,
      remote: remote.filter((b) => !followed.has(b.remote) && !names.has(b.name)),
    };
  }

  /**
   * Goes to a branch, or with `remote` ("origin/name") to a new one following
   * it. `--no-overwrite-ignore` is for the media kept out of Git: by default Git
   * silently replaces an ignored file with the branch's own copy, and deletes it
   * on the way back.
   */
  switchBranch(root, { name, remote }) {
    if (![name, remote ?? name].every(isPlainAddress)) {
      throw new GitError("bad-name", "Unknown branch.");
    }
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      await this.#git(root, [
        "switch",
        "--no-overwrite-ignore",
        ...(remote ? ["--track", "--create", name, remote] : ["--no-guess", name]),
      ]);
    });
  }

  /** Makes a branch at the commit `oid` (or here) and goes to it. */
  createBranch(root, { name, oid }) {
    if (oid && !isSha(oid)) throw new GitError("failed", "Unknown version.");
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      const branch = await this.#refName(root, name);
      const start = oid ? [oid] : [];
      await this.#git(root, ["switch", "--no-overwrite-ignore", "--create", branch, ...start]);
      return branch;
    });
  }

  renameBranch(root, { name, to }) {
    return this.#exclusive(async () => {
      await this.#open(root);
      await this.#git(root, ["branch", "--move", "--", name, await this.#refName(root, to)]);
    });
  }

  /** Rejects with "unmerged" if it has commits of its own, unless `force`. */
  deleteBranch(root, { name, force = false }) {
    return this.#exclusive(async () => {
      await this.#open(root);
      await this.#git(root, ["branch", force ? "-D" : "-d", "--", name]);
    });
  }

  /** Merges a branch into this one; resolves to `{ conflicts }`. */
  merge(root, { name }) {
    if (!isPlainAddress(name)) throw new GitError("bad-name", "Unknown branch.");
    return this.#mergeIn(root, name);
  }

  #mergeIn(root, revision) {
    const args = ["merge", "--no-edit", "--ff", "--no-overwrite-ignore", revision];
    return this.#merging(root, args, [`HEAD...${revision}`]);
  }

  /**
   * Runs a merge or revert, which may stop for conflicts: `{ conflicts, updated }`.
   * `range` is what it brings in, as revisions for `git diff`.
   */
  #merging(root, args, range) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      if (await this.#operation(repo)) throw midway();
      if (!(await this.#hasIdentity(root))) {
        throw new GitError("identity", "Git needs a name and an email address for your commits.");
      }
      await this.#checkUntracked(root, repo, range);
      const before = await this.#head(root);
      const result = await this.#git(root, args, { ok: [0, 1, 2, 128] });
      if (result.code) {
        const { changes } = await this.#changes(root, repo);
        const conflicts = changes.filter((change) => change.kind === "conflict").length;
        if (conflicts) return { conflicts, updated: true };
        const error = explain(result);
        // It may have got as far as starting (a commit hook refused, say).
        const started = await this.#operation(repo);
        if (started && error.code !== "dirty") {
          await this.#git(root, [args[0], "--abort"], { ok: [0, 1, 128] });
        }
        throw error;
      }
      const after = await this.#head(root);
      return { conflicts: 0, updated: before?.oid !== after?.oid };
    });
  }

  // Files Git is told to ignore are fair game to a merge: whatever
  // `--no-overwrite-ignore` says, it only minds them when fast-forwarding.
  async #checkUntracked(root, repo, range) {
    const { code, stdout } = await this.#read(
      root,
      ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", ...range, "--"],
      { ok: [0, 128] },
    );
    if (code) return; // nothing to compare, which the merge itself will say
    const tracked = await this.#read(root, ["ls-files", "-z", "--full-name", "--", ":/"]);
    const known = new Set(fields(tracked.stdout));
    const inWay = [];
    for (const file of fields(stdout)) {
      if (!known.has(file) && (await exists(path.join(repo.top, file)))) inWay.push(file);
    }
    if (inWay.length) {
      throw new GitError("dirty", "That would replace files that aren't in Git.", { files: inWay });
    }
  }

  // --- Conflicts ------------------------------------------------------------------------

  /**
   * A file both sides changed: `text` with Git's conflict markers in it, or
   * null when it can only be taken whole; and whether each side still has it.
   */
  async conflict(root, { path: file }) {
    const repo = await this.#open(root);
    const { stdout } = await this.#read(root, [
      "--literal-pathspecs",
      "ls-files",
      "-u",
      "-z",
      "--",
      this.#spec(repo, file),
    ]);
    const stages = new Set(fields(stdout).map((entry) => /^\d+ \w+ (\d)/.exec(entry)?.[1]));
    const [ours, theirs] = [stages.has("2"), stages.has("3")];
    let text = null;
    let byHand = false;
    if (ours && theirs && !isMedia(file)) {
      const data = await readFile(path.resolve(root, this.#spec(repo, file))).catch(() => null);
      if (data && data.length < MAX_TEXT && !data.includes(0)) text = data.toString("utf8");
      if (text !== null && !/^[<>]{7}( |\r?$)/m.test(text)) {
        byHand = true;
        text = null;
      }
    }
    return { ours, theirs, text, byHand };
  }

  /**
   * Settles a conflict: `use` is "ours", "theirs", "current" for the file as it
   * is on disk, or "text" with the `text` to keep.
   */
  resolve(root, { path: file, use, text }) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      const spec = this.#spec(repo, file);
      const full = path.resolve(root, spec);
      if (use === "text" || use === "current") {
        if (use === "text") await writeFile(full, text);
        await this.#onPaths(root, ["add"], [spec]);
        return;
      }
      if (use !== "ours" && use !== "theirs") throw new GitError("failed", "Unknown choice.");
      const sides = await this.conflict(root, { path: file });
      if (sides[use]) {
        await this.#git(root, ["--literal-pathspecs", "checkout", `--${use}`, "--", spec]);
        await this.#onPaths(root, ["add"], [spec]);
      } else {
        await this.#onPaths(root, ["rm", "--quiet", "--force"], [spec]);
      }
    });
  }

  /** Commits the merge (or revert) once every conflict is settled. */
  finishMerge(root) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      const { changes } = await this.#changes(root, repo);
      if (changes.some((change) => change.kind === "conflict")) {
        throw new GitError("conflicts", "Some files still need a decision.");
      }
      // Files settled and then edited some more.
      const touched = changes.filter((c) => c.staged && c.kind !== "deleted");
      if (touched.length) {
        await this.#onPaths(
          root,
          ["add"],
          touched.map((c) => this.#spec(repo, c.path)),
        );
      }
      await this.#git(root, ["commit", "--quiet", "--no-edit"]);
    });
  }

  /** Goes back to how things were before the merge (or revert). */
  abortMerge(root) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      const operation = await this.#operation(repo);
      if (operation?.kind !== "merge" && operation?.kind !== "revert") return;
      await this.#git(root, [operation.kind, "--abort"]);
    });
  }

  // --- The server ----------------------------------------------------------------------------

  /** Remotes with their real addresses: the one this branch follows, then "origin". */
  async #remoteUrls(root) {
    const remotes = await this.#remotes(root);
    const branch = (
      await this.#read(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], { ok: [0, 1] })
    ).stdout
      .toString("utf8")
      .trim();
    const own = branch
      ? (await this.#read(root, ["config", `branch.${branch}.remote`], { ok: [0, 1] })).stdout
          .toString("utf8")
          .trim()
      : "";
    const rank = (remote) => (remote.name === own ? 0 : remote.name === "origin" ? 1 : 2);
    const sorted = [...remotes].sort((a, b) => rank(a) - rank(b));
    return Promise.all(
      sorted.map(async (remote) => {
        const { stdout } = await this.#read(root, ["remote", "get-url", "--", remote.name]);
        return { ...remote, url: stdout.toString("utf8").trim(), branch };
      }),
    );
  }

  async #remote(root) {
    const [remote] = await this.#remoteUrls(root);
    if (!remote) throw new GitError("no-remote", "This project isn't on a server yet.");
    return remote;
  }

  /** Sets where the project is published ("origin"), or with no `url` forgets it. */
  setRemote(root, { url: typed }) {
    return this.#exclusive(async () => {
      await this.#open(root);
      const has = (await this.#remotes(root)).some((remote) => remote.name === "origin");
      if (!typed) {
        if (has) await this.#git(root, ["remote", "remove", "origin"]);
        return null;
      }
      const url = normalizeAddress(typed);
      await this.#git(root, ["remote", has ? "set-url" : "add", "origin", url]);
      return url;
    });
  }

  /**
   * Finds out what's new on the server. In the background, only for projects
   * that have been synced from Galley before, and without asking anything.
   */
  async fetchRemote(root, { background = false, trustHost = false } = {}) {
    const repo = await this.#open(root);
    if (background && !this.state.synced.includes(repo.gitDir)) return false;
    const remote = await this.#remote(root);
    await this.#online(
      root,
      remote.url,
      ["fetch", "--prune", "--no-recurse-submodules", "--progress", "--", remote.name],
      { background, trustHost },
    );
    this.#remember("synced", repo.gitDir);
    return true;
  }

  /** Merges what the last fetch found into this branch; see `merge`. */
  async mergeUpstream(root) {
    return this.#mergeIn(root, "@{upstream}");
  }

  /** Sends this branch's commits and the names of versions among them. */
  push(root, { trustHost = false } = {}) {
    return this.#exclusive(async () => {
      const repo = await this.#open(root);
      const remote = await this.#remote(root);
      if (!remote.branch) throw new GitError("failed", "Make a branch for this version first.");
      const merge = await this.#read(root, ["config", `branch.${remote.branch}.merge`], {
        ok: [0, 1],
      });
      const target = merge.stdout.toString("utf8").trim() || `refs/heads/${remote.branch}`;
      await this.#online(
        root,
        remote.url,
        [
          "push",
          "--progress",
          "--follow-tags",
          "--set-upstream",
          "--",
          remote.name,
          `refs/heads/${remote.branch}:${target}`,
        ],
        { trustHost },
      );
      this.#remember("synced", repo.gitDir);
    });
  }

  // --- Signing in ------------------------------------------------------------------------------

  /** Servers signed in to: `{ host, username, saved }`. */
  signedIn() {
    return this.accounts.list();
  }

  /**
   * Keeps a sign-in for `host`, checking it first where that's possible (on
   * GitHub, which also says whose it is). Resolves to `{ username, saved }`.
   */
  async signIn({ host, username, secret }) {
    host = String(host ?? "").toLowerCase();
    secret = String(secret ?? "").trim();
    username = String(username ?? "").trim();
    if (!secret) throw new GitError("bad-name", "Enter the token.");
    if (/[\r\n\0]/.test(secret + username)) throw new GitError("bad-name", "That isn't a token.");
    if (host === GITHUB) {
      const response = await this.#github("/user", secret);
      if (response.status === 401) throw new GitError("auth", "GitHub didn't accept that token.");
      const user = await response.json().catch(() => ({}));
      if (!response.ok) throw new GitError("failed", user.message ?? "GitHub didn't answer.");
      // Only the older kind of token says what it may do.
      const scopes = response.headers.get("x-oauth-scopes");
      if (scopes && !/(^|,)\s*(public_)?repo\s*(,|$)/.test(scopes)) {
        throw new GitError(
          "auth",
          "That token can't change repositories. Give it the “repo” scope.",
        );
      }
      username = user.login;
    }
    if (!username) throw new GitError("bad-name", "Enter your user name.");
    const saved = await this.accounts.set(host, { username, secret });
    return { username, saved };
  }

  async signOut({ host }) {
    await this.accounts.remove(host);
  }

  async #github(route, token, body) {
    const response = await this.fetch(`https://api.github.com${route}`, {
      method: body ? "POST" : "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "Galley",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => {
      throw new GitError("offline", "Couldn't reach GitHub. Check your internet connection.");
    });
    return response;
  }

  /** GitHub's token: Galley's own, or the one Git already uses (GitHub's `gh`, say). */
  async #githubToken() {
    const own = await this.accounts.get(GITHUB);
    if (own) return own.secret;
    const { code, stdout } = await this.#read(undefined, ["credential", "fill"], {
      input: `protocol=https\nhost=${GITHUB}\n\n`,
      env: { GCM_INTERACTIVE: "never" },
      ok: [0, 1, 128],
    });
    return code ? null : (/^password=(.+)$/m.exec(stdout.toString("utf8"))?.[1] ?? null);
  }

  /** Makes a repository on GitHub and sets it as where the project is published. */
  async createOnGitHub(root, { name, isPrivate = true }) {
    await this.#open(root);
    const token = await this.#githubToken();
    if (!token) throw new GitError("auth", "Sign in to GitHub first.", { host: GITHUB });
    const repository = String(name ?? "")
      .trim()
      .replace(/\s+/g, "-");
    if (!/^[\w.-]+$/.test(repository)) {
      throw new GitError("bad-name", "Use letters, numbers, hyphens, dots and underscores.");
    }
    const response = await this.#github("/user/repos", token, {
      name: repository,
      private: Boolean(isPrivate),
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) {
      throw new GitError("auth", "GitHub didn't accept the sign-in.", { host: GITHUB });
    }
    if (response.status === 403 || response.status === 404) {
      throw new GitError("auth", "That token can't make repositories.", { host: GITHUB });
    }
    if (response.status === 422) {
      throw new GitError("exists", `You already have a repository called “${repository}”.`);
    }
    if (!response.ok) throw new GitError("failed", result.message ?? "GitHub didn't answer.");
    await this.setRemote(root, { url: result.clone_url });
    return { url: result.clone_url, page: result.html_url };
  }
}

const midway = () =>
  new GitError("midway", "Finish the merge that's in progress first, or cancel it.");

/** `%D` with full names → `{ tags, branches }` (the server's as "origin/main"). */
function parseRefs(text) {
  const tags = [];
  const branches = [];
  for (const ref of text.split(", ").filter(Boolean)) {
    const name = ref.replace(/^HEAD -> /, "");
    if (name.startsWith("tag: refs/tags/")) tags.push(name.slice("tag: refs/tags/".length));
    else if (name.startsWith("refs/heads/")) branches.push(name.slice("refs/heads/".length));
    else if (name.startsWith("refs/remotes/") && !name.endsWith("/HEAD")) {
      branches.push(name.slice("refs/remotes/".length));
    }
  }
  return { tags, branches };
}
