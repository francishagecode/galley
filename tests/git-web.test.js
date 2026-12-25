// Tests the Android app's way to Git servers (android/native/src/bin/
// git-remote-http.rs) in place of Git's own, through host/git.js as the app
// uses it. Needs `cargo build -p galley-android --bin git-remote-http`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { GitService } from "../host/git.js";
import { serveGit } from "./git-server.js";

const helper = path.resolve(process.env.GALLEY_GIT_HTTP ?? "target/debug/git-remote-http");
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "galley-git-web-")));
after(() => rmSync(base, { recursive: true, force: true }));

process.env.GIT_CONFIG_GLOBAL = path.join(base, "gitconfig");
process.env.GIT_CONFIG_SYSTEM = "/dev/null";
writeFileSync(
  process.env.GIT_CONFIG_GLOBAL,
  "[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n",
);

// Servers on this computer aren't behind a proxy, nor is one that doesn't exist.
for (const name of ["http_proxy", "https_proxy", "all_proxy"]) {
  delete process.env[name];
  delete process.env[name.toUpperCase()];
}

// Git's own programs, but for this one.
const ownPrograms = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
const programs = path.join(base, "programs");
mkdirSync(programs);
for (const name of readdirSync(ownPrograms)) {
  if (/^git-remote-(http|ftp)s?$/.test(name)) continue;
  symlinkSync(path.join(ownPrograms, name), path.join(programs, name));
}
for (const name of ["git-remote-http", "git-remote-https"]) {
  symlinkSync(helper, path.join(programs, name));
}
process.env.GIT_EXEC_PATH = programs;

let count = 0;
const folder = (name) => {
  const dir = path.join(base, `${++count}`, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function service() {
  const accounts = new Map();
  return new GitService({
    stateFile: path.join(folder("state"), "git.json"),
    accounts: {
      get: (host) => accounts.get(host) ?? null,
      set: (host, account) => (accounts.set(host, account), true),
      remove: (host) => accounts.delete(host),
      list: () => [],
    },
  });
}

/** An empty repository for pushing to; its folder is what's served. */
function remote() {
  const dir = folder("book.git");
  sh(dir, "init", "-q", "--bare");
  sh(dir, "config", "http.receivepack", "true");
  return dir;
}

async function project(git) {
  const dir = folder("project");
  writeFileSync(path.join(dir, "main.typ"), "= One\n");
  await git.init(dir, { message: "Start" });
  return dir;
}

async function edit(git, dir, file, content) {
  writeFileSync(path.join(dir, file), content);
  await git.commit(dir, { paths: [file], message: `Edit ${file}` });
}

const skip = !existsSync(helper) && "the helper isn't built";

for (const protocol of [true, false]) {
  describe(`${protocol ? "a server of today" : "a server without version 2"}`, { skip }, () => {
    test("takes pushes, and gives clones and fetches", async (t) => {
      const bare = remote();
      const asked = [];
      const { host, close } = await serveGit(path.dirname(bare), {
        protocol,
        onRequest: (request) => asked.push(request.headers["user-agent"]),
      });
      t.after(close);
      const url = `http://${host}/book.git`;
      const git = service();
      const dir = await project(git);
      await git.setRemote(dir, { url });
      await git.push(dir);
      assert.equal(sh(bare, "rev-parse", "main"), sh(dir, "rev-parse", "HEAD"));
      assert.ok(asked.length && asked.every((agent) => /galley/.test(agent)));

      const copy = await git.clone({ url, parent: folder("copies"), name: "copy" });
      assert.equal(readFileSync(path.join(copy, "main.typ"), "utf8"), "= One\n");
      assert.equal(sh(copy, "branch", "--show-current"), "main");

      await edit(git, copy, "main.typ", "= Two\n");
      await git.tag?.(copy, { name: "draft", oid: sh(copy, "rev-parse", "HEAD") });
      await git.push(copy);
      await git.fetchRemote(dir);
      assert.equal((await git.status(dir)).behind, 1);
      await git.mergeUpstream(dir);
      assert.equal(readFileSync(path.join(dir, "main.typ"), "utf8"), "= Two\n");

      // Both changed: the server turns down what doesn't have its commits.
      await edit(git, dir, "a.typ", "a\n");
      await git.push(dir);
      await edit(git, copy, "b.typ", "b\n");
      await assert.rejects(git.push(copy), { code: "rejected" });
      await git.fetchRemote(copy);
      await git.mergeUpstream(copy);
      await git.push(copy);
      assert.equal(sh(bare, "rev-parse", "main"), sh(copy, "rev-parse", "HEAD"));
    });

    test("takes more than fits in one piece", async (t) => {
      const bare = remote();
      const chunked = [];
      const { host, close } = await serveGit(path.dirname(bare), {
        protocol,
        onRequest: (request) => chunked.push(request.headers["transfer-encoding"]),
      });
      t.after(close);
      const url = `http://${host}/book.git`;
      const git = service();
      const dir = await project(git);
      const scan = randomBytes(5 << 20);
      await edit(git, dir, "scan.png", scan);
      await git.setRemote(dir, { url });
      await git.push(dir);
      assert.ok(chunked.includes("chunked"));
      const copy = await git.clone({ url, parent: folder("copies"), name: "copy" });
      assert.deepEqual(readFileSync(path.join(copy, "scan.png")), scan);
    });
  });
}

describe("a server", { skip }, () => {
  test("that needs a sign-in gets it, and only that one", async (t) => {
    const bare = remote();
    const seen = [];
    const { host, close } = await serveGit(path.dirname(bare), {
      onRequest: (request) => seen.push(request.headers.authorization),
      allow: ({ user, secret }) => user === "ada" && secret === "t0ken'$(x)",
    });
    t.after(close);
    const url = `http://${host}/book.git`;
    const git = service();
    const dir = await project(git);
    await git.setRemote(dir, { url });
    await assert.rejects(git.push(dir), { code: "auth", host, signedInAs: null });
    await git.signIn({ host: "elsewhere.org", username: "ada", secret: "t0ken'$(x)" });
    await assert.rejects(git.push(dir), { code: "auth" });
    assert.ok(seen.every((auth) => auth === undefined));
    await git.signIn({ host, username: "ada", secret: "wrong" });
    await assert.rejects(git.push(dir), { code: "auth", signedInAs: "ada" });
    await git.signIn({ host, username: "ada", secret: "t0ken'$(x)" });
    await git.push(dir);
    const copy = await git.clone({ url, parent: folder("copies"), name: "copy" });
    assert.ok(!readFileSync(path.join(copy, ".git/config"), "utf8").includes("t0ken"));
  });

  test("can ask for a sign-in only to push, and only once it's sent something", async (t) => {
    const bare = remote();
    const { host, close } = await serveGit(path.dirname(bare), {
      allow: ({ user, request }) => request.method === "GET" || user === "ada",
    });
    t.after(close);
    const git = service();
    const dir = await project(git);
    await edit(git, dir, "scan.png", randomBytes(3 << 20));
    await git.setRemote(dir, { url: `http://${host}/book.git` });
    await git.signIn({ host, username: "ada", secret: "x" });
    await git.push(dir);
    assert.equal(sh(bare, "rev-parse", "main"), sh(dir, "rev-parse", "HEAD"));
  });

  test("can say that the repository has moved", async (t) => {
    const bare = remote();
    const { host, close } = await serveGit(path.dirname(bare), {
      allow: ({ url }) => {
        if (!url.pathname.startsWith("/old.git/")) return true;
        const location = url.pathname.replace("/old.git/", "/book.git/") + url.search;
        return { status: 301, headers: { location } };
      },
    });
    t.after(close);
    const git = service();
    const dir = await project(git);
    await git.setRemote(dir, { url: `http://${host}/old.git` });
    await git.push(dir);
    assert.equal(sh(bare, "rev-parse", "main"), sh(dir, "rev-parse", "HEAD"));
  });

  test("problems are told apart", async (t) => {
    const { host, close } = await serveGit(path.dirname(remote()), {
      allow: ({ url }) =>
        !url.pathname.startsWith("/private.git/") || {
          status: 403,
          headers: { "content-type": "text/plain" },
          body: "Permission to ada/private denied to eve.\n",
        },
    });
    t.after(close);
    const git = service();
    const clone = (url) => git.clone({ url, parent: folder("copies"), name: "copy" });
    await assert.rejects(clone(`http://${host}/nowhere.git`), { code: "not-found" });
    await assert.rejects(clone(`http://${host}/private.git`), (e) => {
      assert.equal(e.code, "auth");
      assert.match(e.detail, /denied to eve/);
      return true;
    });
    await assert.rejects(clone("http://127.0.0.1:1/x.git"), { code: "offline" });
    await assert.rejects(clone("http://nowhere.invalid/x.git"), { code: "offline" });
    // Not a Git server at all.
    const page = http.createServer((_, response) => response.end("<html>Hello</html>"));
    await new Promise((resolve) => page.listen(0, "127.0.0.1", resolve));
    t.after(() => page.close());
    await assert.rejects(clone(`http://127.0.0.1:${page.address().port}/x.git`), {
      code: "failed",
      message: /is this a git repository/,
    });
  });

  test("that doesn't answer can be given up on", async (t) => {
    const server = http.createServer(() => {});
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => (server.closeAllConnections(), server.close()));
    const git = service();
    const url = `http://127.0.0.1:${server.address().port}/x.git`;
    const cloning = git.clone({ url, parent: folder("copies"), name: "copy" });
    setTimeout(() => git.cancel(), 300);
    await assert.rejects(cloning, { code: "cancelled" });
  });
});
