// Tests electron/git.js against the system's Git, with repositories in a
// temporary folder: `npm test`.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { GitService, normalizeAddress, parseAddress } from "../electron/git.js";

const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "galley-git-")));
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Neither read nor change the settings of whoever runs the tests.
process.env.GIT_CONFIG_GLOBAL = path.join(base, "gitconfig");
process.env.GIT_CONFIG_SYSTEM = "/dev/null";
for (const name of ["AUTHOR", "COMMITTER"]) {
  delete process.env[`GIT_${name}_NAME`];
  delete process.env[`GIT_${name}_EMAIL`];
}

const hasLfs = (() => {
  try {
    execFileSync("git", ["lfs", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const put = (dir, file, content) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
};
const read = (dir, file) => readFileSync(path.join(dir, file), "utf8");

let count = 0;
const folder = (name = "project") => {
  const dir = path.join(base, `${++count}`, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

function service({ fetch } = {}) {
  const accounts = new Map();
  const trashed = [];
  const git = new GitService({
    stateFile: path.join(folder(), "git.json"),
    accounts: {
      get: (host) => accounts.get(host) ?? null,
      set: (host, account) => (accounts.set(host, account), true),
      remove: (host) => accounts.delete(host),
      list: () => [...accounts].map(([host, a]) => ({ host, username: a.username, saved: true })),
    },
    trash: async (file) => {
      trashed.push(file);
      renameSync(file, path.join(folder("trash"), path.basename(file)));
    },
    fetch,
  });
  return Object.assign(git, { trashed, accountMap: accounts });
}

/** Changes a file, and commits it. */
async function edit(git, dir, file, content) {
  put(dir, file, content);
  await git.commit(dir, { paths: [file], message: `Edit ${file}` });
}

/** A project tracked from Galley, with one commit. */
async function project(git, files = { "main.typ": "= One\n" }, options = {}) {
  const dir = folder();
  for (const [file, content] of Object.entries(files)) put(dir, file, content);
  await git.init(dir, { message: "Start", ...options });
  return dir;
}

const commitAll = async (git, dir, message) => {
  const { changes } = await git.status(dir);
  return git.commit(dir, { paths: changes.map((c) => c.path), message });
};

const kinds = async (git, dir) =>
  Object.fromEntries((await git.status(dir)).changes.map((c) => [c.path, c.kind]));

const rejects = (promise, code) =>
  assert.rejects(promise, (e) => {
    assert.equal(e.code, code, `${e.code}: ${e.message}\n${e.detail}`);
    return true;
  });

before(async () => {
  await service().setIdentity({ name: "Ada", email: "ada@example.com" });
});
after(() => rmSync(base, { recursive: true, force: true }));

describe("addresses", () => {
  test("are read and tidied", () => {
    assert.equal(normalizeAddress(" ada/book "), "https://github.com/ada/book.git");
    assert.equal(
      normalizeAddress("https://github.com/ada/book/tree/main"),
      "https://github.com/ada/book.git",
    );
    assert.equal(normalizeAddress("https://codeberg.org/a/b"), "https://codeberg.org/a/b");
    assert.equal(parseAddress("git@github.com:ada/book.git").host, "github.com");
    assert.equal(parseAddress("ssh://git@host.org:22/x.git").kind, "ssh");
    assert.equal(parseAddress("https://u:p@Host.org:8443/x").origin, "https://host.org:8443");
    assert.equal(parseAddress("/srv/book.git"), null);
    assert.equal(parseAddress("C:\\books\\one"), null);
  });

  test("that would run a program are refused", () => {
    for (const url of ["ext::sh -c id", "--upload-pack=id", "", "fd::17"]) {
      assert.throws(() => normalizeAddress(url), { code: "bad-url" });
    }
  });
});

describe("tracking a project", () => {
  test("starts with everything committed", async () => {
    const git = service();
    const dir = folder();
    put(dir, "main.typ", "= One\n");
    put(dir, ".DS_Store", "x");
    assert.equal((await git.status(dir)).state, "none");
    assert.deepEqual(await git.init(dir, { message: "Start" }), { committed: true });
    const status = await git.status(dir);
    assert.equal(status.state, "ready");
    assert.equal(status.branch, "main");
    assert.deepEqual(status.changes, []);
    assert.equal(status.head.subject, "Start");
    assert.equal(status.head.canUndo, false); // nothing before it to go back to
    assert.equal(sh(dir, "ls-files"), ".gitignore\nmain.typ");
    await rejects(git.init(dir), "exists");
  });

  test("needs a name first", async () => {
    const git = service();
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = path.join(base, "nobody");
    try {
      const dir = await project(git);
      assert.equal((await git.status(dir)).unborn, true);
      await rejects(git.commit(dir, { paths: ["main.typ"], message: "x" }), "identity");
      await rejects(git.setIdentity({ name: "Bo", email: "nope" }), "bad-name");
      await git.setIdentity({ name: "Bo", email: "bo@example.com" });
      await commitAll(git, dir, "First");
      assert.equal(sh(dir, "log", "--format=%an %s"), "Bo First");
    } finally {
      process.env.GIT_CONFIG_GLOBAL = saved;
    }
  });
});

describe("changes", () => {
  test("only what's picked is committed, whatever it's called", async () => {
    const git = service();
    const dir = await project(git, {
      "main.typ": "a\n",
      "c[1].typ": "a\n",
      "gone.typ": "a\n",
      "staged-gone.typ": "a\n",
      "other.typ": "a\n",
    });
    put(dir, "c[1].typ", "b\n");
    put(dir, 'é "x".typ', "new\n");
    put(dir, "other.typ", "b\n");
    rmSync(path.join(dir, "gone.typ"));
    sh(dir, "rm", "-q", "staged-gone.typ");
    sh(dir, "add", "other.typ"); // staged elsewhere: still not picked
    assert.deepEqual(await kinds(git, dir), {
      "c[1].typ": "edited",
      "gone.typ": "deleted",
      "other.typ": "edited",
      "staged-gone.typ": "deleted",
      'é "x".typ': "new",
    });
    await git.commit(dir, {
      paths: ["c[1].typ", "gone.typ", "staged-gone.typ", 'é "x".typ'],
      message: "# Not a comment\n\nMore",
    });
    assert.deepEqual(await kinds(git, dir), { "other.typ": "edited" });
    assert.equal(sh(dir, "log", "-1", "--format=%s"), "# Not a comment");
    await rejects(git.commit(dir, { paths: ["nope"], message: "x" }), "empty");
  });

  test("a rename made elsewhere is committed whole", async () => {
    const git = service();
    const dir = await project(git, { "a.typ": "some text\n".repeat(20) });
    sh(dir, "mv", "a.typ", "b.typ");
    const [change] = (await git.status(dir)).changes;
    assert.deepEqual([change.kind, change.from, change.path], ["renamed", "a.typ", "b.typ"]);
    await git.commit(dir, { paths: ["b.typ"], message: "Rename" });
    assert.deepEqual((await git.status(dir)).changes, []);
    assert.ok(!sh(dir, "ls-files").includes("a.typ"));
  });

  test("the last commit can be taken back until it's sent", async () => {
    const git = service();
    const dir = await project(git);
    put(dir, "main.typ", "= Two\n");
    put(dir, "new.typ", "x\n");
    await commitAll(git, dir, "Second\n\nWith a body");
    assert.deepEqual(await git.undoCommit(dir), { message: "Second\n\nWith a body" });
    assert.deepEqual(await kinds(git, dir), { "main.typ": "edited", "new.typ": "new" });
    await rejects(git.undoCommit(dir), "failed");
  });

  test("discarding restores edits and trashes new files", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "a\n", "gone.typ": "a\n", "keep.typ": "a\n" });
    put(dir, "main.typ", "b\n");
    put(dir, "keep.typ", "b\n");
    put(dir, "new.typ", "x\n");
    put(dir, "added.typ", "x\n");
    sh(dir, "add", "added.typ");
    rmSync(path.join(dir, "gone.typ"));
    await git.discard(dir, { paths: ["main.typ", "gone.typ", "new.typ", "added.typ"] });
    assert.equal(read(dir, "main.typ"), "a\n");
    assert.equal(read(dir, "gone.typ"), "a\n");
    assert.deepEqual(git.trashed.map((f) => path.basename(f)).sort(), ["added.typ", "new.typ"]);
    assert.deepEqual(await kinds(git, dir), { "keep.typ": "edited" });
  });

  test("a new file can be ignored", async () => {
    const git = service();
    const dir = await project(git);
    put(dir, "out [draft]!.pdf", "x");
    put(dir, "out d!.pdf", "x");
    await git.ignore(dir, { path: "out [draft]!.pdf" });
    assert.deepEqual(await kinds(git, dir), { ".gitignore": "edited", "out d!.pdf": "new" });
  });

  test("in a folder of a larger repository, only the folder counts", async () => {
    const git = service();
    const top = await project(git, { "docs/main.typ": "a\n", "code.js": "a\n" });
    const dir = path.join(top, "docs");
    put(top, "code.js", "b\n");
    put(top, "docs/main.typ", "b\n");
    put(top, "docs/img/a.typ", "b\n");
    const { changes } = await git.status(dir);
    assert.deepEqual(
      changes.map((c) => [c.path, c.rel, c.abs]),
      [
        ["docs/main.typ", "main.typ", path.join(dir, "main.typ")],
        ["docs/img/a.typ", "img/a.typ", path.join(dir, "img/a.typ")],
      ],
    );
    await commitAll(git, dir, "Docs");
    assert.deepEqual(await kinds(git, top), { "code.js": "edited" });
    assert.equal((await git.log(dir)).commits.length, 2);
    const [{ oid }] = (await git.log(dir)).commits;
    await git.restoreAll(dir, { oid: sh(top, "rev-parse", "HEAD~1") });
    assert.equal(read(dir, "main.typ"), "a\n");
    assert.equal(read(top, "code.js"), "b\n");
    await git.discard(dir, { paths: ["docs/main.typ", "docs/img/a.typ"] });
    assert.equal(read(dir, "main.typ"), "b\n");
    assert.equal((await git.commitFiles(dir, { oid })).length, 2);
  });
});

describe("versions", () => {
  test("are listed with their files, names and differences", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "one\ntwo\nthree\n", "a.png": PNG });
    put(dir, "main.typ", "one\n2\nthree\n");
    rmSync(path.join(dir, "a.png"));
    put(dir, "new.typ", "hello\n");
    const now = await git.diff(dir, { path: "main.typ", kind: "edited" });
    assert.match(now.patch, /^@@ -1,3 \+1,3 @@\n one\n-two\n\+2\n three\n$/);
    const added = await git.diff(dir, { path: "new.typ", kind: "new" });
    assert.equal(added.patch, "@@ -0,0 +1,1 @@\n+hello\n");
    await commitAll(git, dir, "Second");
    const { commits, more } = await git.log(dir, { limit: 1 });
    assert.equal(more, true);
    const [{ oid, author, unsent }] = commits;
    assert.equal(author, "Ada");
    assert.equal(unsent, false); // there's nowhere to send it
    await git.tag(dir, { oid, name: "First draft" });
    assert.deepEqual((await git.log(dir)).commits[0].tags, ["First-draft"]);
    await rejects(git.tag(dir, { oid, name: "First draft" }), "exists");
    await git.deleteTag(dir, { name: "First-draft" });
    const files = await git.commitFiles(dir, { oid });
    assert.deepEqual(
      files.map((f) => [f.path, f.kind]),
      [
        ["a.png", "deleted"],
        ["main.typ", "edited"],
        ["new.typ", "new"],
      ],
    );
    assert.equal((await git.diff(dir, { oid, path: "main.typ", kind: "edited" })).patch, now.patch);
    const image = await git.diff(dir, { oid, path: "a.png", kind: "deleted", image: true });
    assert.equal(image.after, null);
    const blob = await git.blob(dir, image.before, "a.png");
    assert.deepEqual(await blob.data(), PNG);
    assert.equal(await git.blob(dir, oid, "a.png"), null);
    assert.equal(await git.blob(dir, "--help", "a.png"), null);
    const first = (await git.log(dir)).commits[1].oid;
    assert.equal((await git.commitFiles(dir, { oid: first })).length, 3);
    const start = await git.diff(dir, { oid: first, path: "main.typ", kind: "new" });
    assert.match(start.patch, /^@@ -0,0 \+1,3 @@/);
    assert.equal((await git.log(dir, { file: "new.typ" })).commits.length, 1);
  });

  test("come back as changes, never over uncommitted work", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "one\n", "old.typ": "old\n" });
    const oid = (await git.status(dir)).head.oid;
    put(dir, "main.typ", "two\n");
    put(dir, "later.typ", "later\n");
    rmSync(path.join(dir, "old.typ"));
    await commitAll(git, dir, "Second");

    put(dir, "main.typ", "unsaved\n");
    await rejects(git.restoreAll(dir, { oid }), "dirty");
    await rejects(git.restoreFile(dir, { oid, path: "main.typ" }), "dirty");
    assert.equal(read(dir, "main.typ"), "unsaved\n");
    await git.restoreFile(dir, { oid, path: "main.typ", force: true });
    assert.equal(read(dir, "main.typ"), "one\n");
    await git.discard(dir, { paths: ["main.typ"] });

    // A file Git doesn't know about, where the old version had one.
    put(dir, "old.typ", "mine\n");
    await rejects(git.restoreAll(dir, { oid }), "dirty");
    put(dir, ".git/info/exclude", "old.typ\n"); // nor when it's told to ignore it
    await rejects(git.restoreAll(dir, { oid }), "dirty");
    await rejects(git.restoreFile(dir, { oid, path: "old.typ" }), "dirty");
    assert.equal(read(dir, "old.typ"), "mine\n");
    rmSync(path.join(dir, "old.typ"));

    put(dir, "notes.typ", "new, and not in the way\n");
    await git.restoreAll(dir, { oid });
    assert.equal(read(dir, "main.typ"), "one\n");
    assert.equal(read(dir, "old.typ"), "old\n");
    assert.ok(!existsSync(path.join(dir, "later.typ")));
    assert.ok(existsSync(path.join(dir, "notes.typ")));
  });

  test("can be undone with a new commit", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "one\n" });
    put(dir, "main.typ", "two\n");
    const { oid } = await commitAll(git, dir, "Second");
    assert.deepEqual(await git.revert(dir, { oid }), { conflicts: 0, updated: true });
    assert.equal(read(dir, "main.typ"), "one\n");
    put(dir, "main.typ", "three\n");
    await commitAll(git, dir, "Third");
    assert.equal((await git.revert(dir, { oid })).conflicts, 1);
    assert.equal((await git.status(dir)).operation.kind, "revert");
    await git.abortMerge(dir);
    assert.equal(read(dir, "main.typ"), "three\n");
    assert.equal((await git.status(dir)).operation, null);
  });
});

describe("branches", () => {
  test("are made, switched, renamed, merged and deleted", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "one\n" });
    assert.equal(await git.createBranch(dir, { name: "New chapter" }), "New-chapter");
    await rejects(git.createBranch(dir, { name: "New chapter" }), "exists");
    for (const name of ["", "-x", "a..b", "a~b"]) {
      await rejects(git.createBranch(dir, { name }), "bad-name");
    }
    put(dir, "main.typ", "two\n");
    await commitAll(git, dir, "Second");
    await git.switchBranch(dir, { name: "main" });
    assert.equal(read(dir, "main.typ"), "one\n");
    await git.renameBranch(dir, { name: "New-chapter", to: "chapter" });
    await rejects(git.deleteBranch(dir, { name: "chapter" }), "unmerged");
    put(dir, "main.typ", "edited\n");
    await rejects(git.switchBranch(dir, { name: "chapter" }), "dirty");
    await rejects(git.merge(dir, { name: "chapter" }), "dirty");
    await git.discard(dir, { paths: ["main.typ"] });
    assert.deepEqual(await git.merge(dir, { name: "chapter" }), { conflicts: 0, updated: true });
    assert.equal(read(dir, "main.typ"), "two\n");
    await git.deleteBranch(dir, { name: "chapter" });
    const { local } = await git.branches(dir);
    assert.deepEqual(
      local.map((b) => [b.name, b.current]),
      [["main", true]],
    );
  });

  test("switching never touches files kept out of Git", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "one\n" });
    await git.createBranch(dir, { name: "with-image" });
    put(dir, "a.png", PNG);
    await commitAll(git, dir, "Image");
    await git.switchBranch(dir, { name: "main" });
    await git.setMedia(dir, { mode: "local" });
    await commitAll(git, dir, "Keep media out");
    put(dir, "a.png", "mine, and only here");
    assert.deepEqual((await git.status(dir)).changes, []);
    assert.equal((await git.status(dir)).media.localOnly, 1);
    await rejects(git.switchBranch(dir, { name: "with-image" }), "dirty");
    await rejects(git.merge(dir, { name: "with-image" }), "dirty");
    assert.equal(read(dir, "a.png"), "mine, and only here");
    assert.equal((await git.status(dir)).operation, null);
  });

  test("a conflict settled by hand in the editor is kept", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "one\n" });
    await git.createBranch(dir, { name: "side" });
    await edit(git, dir, "main.typ", "theirs\n");
    await git.switchBranch(dir, { name: "main" });
    await edit(git, dir, "main.typ", "ours\n");
    assert.equal((await git.merge(dir, { name: "side" })).conflicts, 1);
    assert.equal((await git.conflict(dir, { path: "main.typ" })).byHand, false);

    // Halfway through, it isn't settled yet.
    put(dir, "main.typ", "ours\ntheirs\n>>>>>>> side\n");
    const half = await git.conflict(dir, { path: "main.typ" });
    assert.equal(half.byHand, false);
    assert.match(half.text, />>>>>>> side/);

    put(dir, "main.typ", "ours, and theirs\n");
    const settled = await git.conflict(dir, { path: "main.typ" });
    assert.deepEqual(settled, { ours: true, theirs: true, text: null, byHand: true });
    await git.resolve(dir, { path: "main.typ", use: "current" });
    await git.finishMerge(dir);
    assert.equal(sh(dir, "show", "HEAD:main.typ"), "ours, and theirs");
    assert.equal(sh(dir, "status", "--short"), "");
  });

  test("conflicts are settled file by file", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "a\nb\nc\n", "a.png": PNG, "d.typ": "d\n" });
    await git.createBranch(dir, { name: "side" });
    put(dir, "main.typ", "a\nside\nc\n");
    put(dir, "a.png", "side");
    rmSync(path.join(dir, "d.typ"));
    await commitAll(git, dir, "Side");
    await git.switchBranch(dir, { name: "main" });
    put(dir, "main.typ", "a\nmain\nc\n");
    put(dir, "a.png", "main");
    put(dir, "d.typ", "dd\n");
    await commitAll(git, dir, "Main");

    assert.equal((await git.merge(dir, { name: "side" })).conflicts, 3);
    const status = await git.status(dir);
    assert.deepEqual(status.operation, { kind: "merge", title: "Merge branch 'side'" });
    await rejects(git.commit(dir, { paths: ["main.typ"], message: "x" }), "midway");
    await rejects(git.discard(dir, { paths: ["main.typ"] }), "midway");
    await rejects(git.finishMerge(dir), "conflicts");
    const text = await git.conflict(dir, { path: "main.typ" });
    assert.match(text.text, /<<<<<<< HEAD\nmain\n=======\nside\n>>>>>>> side/);
    assert.deepEqual(await git.conflict(dir, { path: "a.png" }), {
      ours: true,
      theirs: true,
      text: null,
      byHand: false,
    });
    assert.equal((await git.conflict(dir, { path: "d.typ" })).theirs, false);
    assert.equal((await (await git.blob(dir, ":3", "a.png")).data()).toString(), "side");

    await git.resolve(dir, { path: "main.typ", use: "text", text: "a\nboth\nc\n" });
    await git.resolve(dir, { path: "a.png", use: "theirs" });
    await git.resolve(dir, { path: "d.typ", use: "theirs" });
    put(dir, "main.typ", "a\nboth, polished\nc\n");
    await git.finishMerge(dir);
    assert.deepEqual((await git.status(dir)).changes, []);
    assert.equal(sh(dir, "show", "HEAD:main.typ"), "a\nboth, polished\nc");
    assert.equal(read(dir, "a.png"), "side");
    assert.ok(!existsSync(path.join(dir, "d.typ")));
    assert.equal(sh(dir, "log", "-1", "--format=%P").split(" ").length, 2);
  });
});

describe("media", () => {
  test("rules are written beside the project's own, and taken out again", async () => {
    const git = service();
    const dir = await project(git);
    const own = read(dir, ".gitignore");
    await git.setMedia(dir, { mode: "local" });
    assert.ok(read(dir, ".gitignore").startsWith(own));
    put(dir, "IMG.JPG", "x");
    put(dir, "a.svg", "x");
    const { changes, media } = await git.status(dir);
    assert.deepEqual([media.mode, media.localOnly, changes.length], ["local", 2, 1]);
    await git.setMedia(dir, { mode: "git" });
    assert.equal(read(dir, ".gitignore"), own);
    assert.equal((await git.status(dir)).media.mode, "git");
  });

  test("already in the repository stays there when new media is kept out", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "a\n", "a.png": PNG });
    assert.deepEqual(await git.setMedia(dir, { mode: "local" }), { tracked: 1 });
    await commitAll(git, dir, "Keep out");
    assert.ok(sh(dir, "ls-files").includes("a.png"));
  });

  test("goes to LFS and back", { skip: !hasLfs && "needs git-lfs" }, async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "a\n", "a.png": PNG, "b.svg": "<svg/>" });
    await git.setMedia(dir, { mode: "lfs" });
    assert.deepEqual(await kinds(git, dir), { ".gitattributes": "new", "a.png": "edited" });
    await commitAll(git, dir, "LFS");
    assert.deepEqual((await git.status(dir)).changes, []);
    assert.match(sh(dir, "show", "HEAD:a.png"), /^version https:\/\/git-lfs/);
    assert.equal(sh(dir, "show", "HEAD:b.svg"), "<svg/>");
    assert.deepEqual(readFileSync(path.join(dir, "a.png")), PNG);
    const head = await git.blob(dir, "HEAD", "a.png");
    assert.deepEqual(await head.data(), PNG);

    // One more type, which is remembered.
    put(dir, "data.bin", "x".repeat(500));
    await git.setMedia(dir, { mode: "lfs", alsoLfs: ["data.bin"] });
    await git.setMedia(dir, { mode: "lfs" });
    await commitAll(git, dir, "More");
    assert.match(sh(dir, "show", "HEAD:data.bin"), /^version https:\/\/git-lfs/);

    await git.setMedia(dir, { mode: "git" });
    await commitAll(git, dir, "Back");
    assert.ok(!existsSync(path.join(dir, ".gitattributes")));
    const { stdout } = await new Promise((resolve) => {
      const child = spawn("git", ["cat-file", "blob", "HEAD:a.png"], { cwd: dir });
      const out = [];
      child.stdout.on("data", (chunk) => out.push(chunk));
      child.on("close", () => resolve({ stdout: Buffer.concat(out) }));
    });
    assert.deepEqual(stdout, PNG);
  });

  test("rules made with `git lfs track` are understood", { skip: !hasLfs }, async () => {
    const git = service();
    const dir = await project(git);
    sh(dir, "lfs", "install", "--local");
    sh(dir, "lfs", "track", "*.png", "*.zip");
    const status = await git.status(dir);
    assert.equal(status.state, "ready"); // LFS's own hooks and filters are no surprise
    assert.equal(status.media.mode, "lfs");
    await git.setMedia(dir, { mode: "git" });
    assert.equal(read(dir, ".gitattributes").trim(), "*.zip filter=lfs diff=lfs merge=lfs -text");
  });
});

describe("a server", () => {
  const remote = () => {
    const dir = folder("book.git");
    sh(dir, "init", "--quiet", "--bare", "--initial-branch=main");
    return dir;
  };

  test("takes and gives commits", async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "a\nb\nc\nd\ne\n" });
    await rejects(git.fetchRemote(dir), "no-remote");
    const url = remote();
    await git.setRemote(dir, { url });
    assert.equal(await git.fetchRemote(dir, { background: true }), false); // not synced yet
    await git.push(dir);
    let status = await git.status(dir);
    assert.deepEqual([status.upstream, status.ahead, status.behind], ["origin/main", 0, 0]);
    assert.equal(status.head.canUndo, false);

    const other = await git.clone({ url, parent: folder(), name: "copy" });
    put(other, "main.typ", "A\nb\nc\nd\ne\n");
    await commitAll(git, other, "Theirs");
    assert.equal((await git.log(other)).commits[0].unsent, true);
    await git.push(other);
    put(dir, "main.typ", "a\nb\nc\nd\nE\n");
    await commitAll(git, dir, "Mine");
    await git.tag(dir, { oid: (await git.status(dir)).head.oid, name: "v1" });
    await rejects(git.push(dir), "rejected");
    assert.equal(await git.fetchRemote(dir, { background: true }), true);
    status = await git.status(dir);
    assert.deepEqual([status.ahead, status.behind], [1, 1]);
    assert.deepEqual(await git.mergeUpstream(dir), { conflicts: 0, updated: true });
    assert.equal(read(dir, "main.typ"), "A\nb\nc\nd\nE\n");
    await git.push(dir);
    assert.equal(sh(url, "tag"), "v1");
    assert.deepEqual(await git.mergeUpstream(dir), { conflicts: 0, updated: false });

    await git.createBranch(dir, { name: "draft" });
    await git.push(dir);
    await git.fetchRemote(other);
    const { remote: elsewhere } = await git.branches(other);
    assert.deepEqual(
      elsewhere.map((b) => b.remote),
      ["origin/draft"],
    );
    await git.switchBranch(other, { name: "draft", remote: "origin/draft" });
    assert.equal((await git.status(other)).upstream, "origin/draft");
    sh(url, "branch", "-D", "draft");
    await git.fetchRemote(other);
    assert.equal((await git.status(other)).upstreamGone, true);
    await git.setRemote(dir, { url: "" });
    assert.deepEqual((await git.status(dir)).remotes, []);
  });

  test("problems are told apart", async () => {
    const git = service();
    await rejects(git.clone({ url: "/nowhere/x.git", parent: folder(), name: "a" }), "not-found");
    await rejects(
      git.clone({ url: "http://127.0.0.1:1/x.git", parent: folder(), name: "a" }),
      "offline",
    );
    await rejects(git.clone({ url: "a/b", parent: folder(), name: "../x" }), "bad-name");
    const [one, two] = [await project(git), await project(git)];
    const url = remote();
    await git.setRemote(one, { url });
    await git.push(one);
    await git.setRemote(two, { url });
    sh(two, "commit", "-q", "--amend", "-m", "Unlike the other");
    await git.fetchRemote(two);
    sh(two, "branch", "--set-upstream-to=origin/main");
    await rejects(git.mergeUpstream(two), "unrelated");
  });

  test("keeps LFS files", { skip: !hasLfs && "needs git-lfs" }, async () => {
    const git = service();
    const dir = await project(git, { "main.typ": "a\n", "a.png": PNG }, { media: "lfs" });
    const url = `file://${remote()}`;
    await git.setRemote(dir, { url });
    await git.push(dir);
    const copy = await git.clone({ url, parent: folder(), name: "copy" });
    assert.deepEqual(readFileSync(path.join(copy, "a.png")), PNG);
    assert.deepEqual((await git.status(copy)).changes, []);
    // Cloned without LFS: pointers, which can be downloaded later.
    const bare = path.join(folder(), "bare");
    sh(base, "clone", "-q", url, bare);
    assert.equal((await git.status(bare)).media.missing, 1);
    await git.downloadMedia(bare);
    assert.equal((await git.status(bare)).media.missing, 0);
    assert.deepEqual(readFileSync(path.join(bare, "a.png")), PNG);
  });

  test("that needs a sign-in gets it, and no other server does", async (t) => {
    const root = path.dirname(remote());
    sh(path.join(root, "book.git"), "config", "http.receivepack", "true");
    const seen = [];
    const server = http.createServer((request, response) => {
      const auth = request.headers.authorization;
      seen.push(auth);
      const [user, secret] = Buffer.from(auth?.split(" ")[1] ?? "", "base64")
        .toString()
        .split(":");
      if (user !== "ada" || secret !== "t0ken'$(x)") {
        response.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
        return;
      }
      const url = new URL(request.url, "http://x");
      const cgi = spawn("git", ["http-backend"], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: request.method,
          CONTENT_TYPE: request.headers["content-type"] ?? "",
          HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
          REMOTE_USER: user,
        },
      });
      request.pipe(cgi.stdin);
      const out = [];
      cgi.stdout.on("data", (chunk) => out.push(chunk));
      cgi.on("close", () => {
        const all = Buffer.concat(out);
        const split = all.indexOf("\r\n\r\n");
        const headers = all.subarray(0, split).toString().split("\r\n");
        for (const line of headers) {
          const [name, value] = line.split(/: (.*)/);
          if (name.toLowerCase() === "status") response.statusCode = parseInt(value, 10);
          else response.setHeader(name, value);
        }
        response.end(all.subarray(split + 4));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const host = `127.0.0.1:${server.address().port}`;
    const url = `http://${host}/book.git`;

    const git = service();
    const dir = await project(git);
    await git.setRemote(dir, { url });
    await assert.rejects(git.push(dir), { code: "auth", host, signedInAs: null });
    await git.signIn({ host: "elsewhere.org", username: "ada", secret: "t0ken'$(x)" });
    await assert.rejects(git.push(dir), { code: "auth" });
    assert.ok(seen.every((auth) => auth === undefined)); // it was for the other one
    await git.signIn({ host, username: "ada", secret: "wrong" });
    await assert.rejects(git.push(dir), { code: "auth", signedInAs: "ada" });
    await git.signIn({ host, username: "ada", secret: "t0ken'$(x)" });
    await git.push(dir);
    const copy = await git.clone({ url, parent: folder(), name: "copy" });
    assert.equal(read(copy, "main.typ"), "= One\n");
    assert.ok(!read(copy, ".git/config").includes("t0ken"));
    await git.signOut({ host });
    await assert.rejects(git.fetchRemote(dir), { code: "auth" });
  });

  test("a clone can be cancelled", async (t) => {
    const server = http.createServer(() => {}); // never answers
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => (server.closeAllConnections(), server.close()));
    const git = service();
    const parent = folder();
    const url = `http://127.0.0.1:${server.address().port}/x.git`;
    const cloning = git.clone({ url, parent, name: "copy" });
    setTimeout(() => git.cancel(), 300);
    await rejects(cloning, "cancelled");
    assert.ok(!existsSync(path.join(parent, "copy")));
  });
});

describe("GitHub", () => {
  const answer = (status, body, headers = {}) =>
    new Response(JSON.stringify(body), { status, headers });

  test("checks a token before keeping it", async () => {
    let reply = answer(401, {});
    const git = service({ fetch: async () => reply });
    const signIn = () => git.signIn({ host: "github.com", secret: "abc" });
    await rejects(signIn(), "auth");
    reply = answer(200, { login: "ada" }, { "x-oauth-scopes": "gist, read:org" });
    await rejects(signIn(), "auth");
    assert.deepEqual(git.signedIn(), []);
    reply = answer(200, { login: "ada" }, { "x-oauth-scopes": "repo, gist" });
    assert.deepEqual(await signIn(), { username: "ada", saved: true });
  });

  test("makes a repository and sets it as the remote", async () => {
    const calls = [];
    const git = service({
      fetch: async (url, options) => {
        calls.push([url, options]);
        if (url.endsWith("/user")) return answer(200, { login: "ada" });
        const { name } = JSON.parse(options.body);
        if (name === "taken") return answer(422, { message: "exists" });
        return answer(201, { clone_url: `https://github.com/ada/${name}.git`, html_url: "x" });
      },
    });
    const dir = await project(git);
    await rejects(git.createOnGitHub(dir, { name: "My book" }), "auth");
    await git.signIn({ host: "github.com", secret: "abc" });
    await rejects(git.createOnGitHub(dir, { name: "taken" }), "exists");
    await git.createOnGitHub(dir, { name: "My book" });
    const [url, options] = calls.at(-1);
    assert.equal(url, "https://api.github.com/user/repos");
    assert.deepEqual(JSON.parse(options.body), { name: "My-book", private: true });
    const [remote] = (await git.status(dir)).remotes;
    assert.equal(remote.url, "https://github.com/ada/My-book.git");
    assert.equal(remote.page, "https://github.com/ada/My-book");
  });
});

describe("a repository from someone else", () => {
  const plant = (dir, key, value) => sh(dir, "config", key, value);
  const make = () => {
    const dir = folder();
    put(dir, "main.typ", "a\n");
    sh(dir, "init", "-q");
    sh(dir, "add", ".");
    sh(dir, "commit", "-qm", "x");
    return dir;
  };

  test("runs nothing of its own until it's allowed to", async () => {
    const git = service();
    const dir = make();
    const mark = path.join(dir, "ran");
    plant(dir, "core.fsmonitor", `touch '${mark}'; false`);
    plant(dir, "filter.x.clean", `touch '${mark}'; cat`);
    put(dir, ".gitattributes", "*.typ filter=x\n");
    put(dir, "main.typ", "b\n");
    const status = await git.status(dir);
    assert.equal(status.state, "untrusted");
    assert.deepEqual(status.programs.map((p) => p.what).sort(), [
      "core.fsmonitor",
      "filter.x.clean",
    ]);
    await rejects(git.commit(dir, { paths: ["main.typ"], message: "x" }), "untrusted");
    await rejects(git.fetchRemote(dir), "untrusted");
    assert.ok(!existsSync(mark));
    await git.trust(dir);
    assert.equal((await git.status(dir)).state, "ready");
    assert.ok(existsSync(mark)); // so the settings above really do run
  });

  test("is asked about for hooks, helpers and odd addresses", async () => {
    const git = service();
    for (const set of [
      (dir) => plant(dir, "core.sshCommand", "id"),
      (dir) => plant(dir, "core.hooksPath", "hooks"),
      (dir) => plant(dir, "credential.https://github.com.helper", "!id"),
      (dir) => plant(dir, "remote.origin.url", "ext::sh -c id"),
      (dir) => plant(dir, "filter.lfs.process", "git-lfs filter-process; id"),
      (dir) => {
        put(dir, "more", "[core]\n\tsshCommand = id\n");
        plant(dir, "include.path", "../more");
      },
      (dir) => {
        put(dir, ".git/hooks/pre-commit", "#!/bin/sh\nid\n");
        chmodSync(path.join(dir, ".git/hooks/pre-commit"), 0o755);
      },
      (dir) => {
        put(dir, ".git/hooks/pre-push", '#!/bin/sh\nid\ngit lfs pre-push "$@"\n');
        chmodSync(path.join(dir, ".git/hooks/pre-push"), 0o755);
      },
    ]) {
      const dir = make();
      assert.equal((await git.status(dir)).state, "ready");
      set(dir);
      assert.equal((await git.status(dir)).state, "untrusted", String(set));
    }
  });
});
