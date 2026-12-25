import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { disarm, harmless } from "../android/web/disarm.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

test("a repository from elsewhere runs nothing, and keeps its versions", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "galley-disarm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "Tides");
  const inner = path.join(root, "parts");
  const ran = path.join(dir, "ran");
  for (const repo of [root, inner]) {
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "Ada");
    git(repo, "config", "user.email", "ada@example.com");
    writeFileSync(path.join(repo, "main.typ"), "= Tides\n");
    writeFileSync(path.join(repo, ".gitattributes"), "*.typ filter=evil diff=evil\n");
    git(repo, "add", "main.typ", ".gitattributes");
    git(repo, "commit", "-qm", "The start");
  }
  // One in the other, like a submodule; its folder has another name.
  git(root, "-c", "advice.addEmbeddedRepo=false", "add", "parts");
  git(root, "commit", "-qm", "With its parts");
  git(root, "remote", "add", "origin", "https://example.com/ada/tides.git");
  renameSync(path.join(inner, ".git"), path.join(root, "innocent"));
  writeFileSync(path.join(inner, ".git"), "gitdir: ../innocent\n");
  for (const folder of [path.join(root, ".git"), path.join(root, "innocent")]) {
    const set = (key, value) => git(dir, "config", "--file", path.join(folder, "config"), key, value); // prettier-ignore
    for (const key of ["core.fsmonitor", "filter.evil.clean", "diff.evil.textconv"]) {
      set(key, `sh -c 'touch ${ran}; cat' --`);
    }
    set("include.path", path.join(dir, "more"));
    const hook = path.join(folder, "hooks/post-commit");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
  }
  const use = () => {
    for (const repo of [inner, root]) {
      writeFileSync(path.join(repo, "main.typ"), `= Tides ${Math.random()}\n`);
      git(repo, "status");
      git(repo, "diff");
      git(repo, "commit", "-qam", "More");
    }
  };
  use();
  assert.ok(existsSync(ran), "it did run something before");
  rmSync(ran);

  await disarm(root);
  use();
  assert.ok(!existsSync(ran));
  assert.equal(git(root, "log", "--format=%s").trim().split("\n").at(-1), "The start");
  assert.equal(git(root, "remote", "get-url", "origin").trim(), "https://example.com/ada/tides.git"); // prettier-ignore
  assert.equal(git(root, "config", "user.name").trim(), "Ada");
});

test("only settings that run nothing are kept", () => {
  const kept = harmless(
    [
      '[core] bare = false\n\tsshCommand = "touch x"',
      '[remote "a\\"b"]\n\turl = "https://example.com/a#b" \n\tuploadpack = evil',
      '[remote "x]\n[core]\n\tfsmonitor = evil"]\n\turl = y',
      '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = evil',
      '[submodule "s"]\n\tupdate = !evil\n\tactive',
      "[branch.main]\n\tmerge = refs/heads/ma\\\nin ; the usual one",
    ].join("\n"),
  );
  assert.doesNotMatch(kept, /evil|touch/);
  assert.match(kept, /\[core\]\n\tbare = "false"/);
  assert.match(kept, /\[remote "a\\"b"\]\n\turl = "https:\/\/example.com\/a#b"/);
  assert.match(kept, /\[filter "lfs"\]\n\tclean = "git-lfs clean -- %f"/);
  assert.match(kept, /\[submodule "s"\]\n\tactive = "true"/);
  assert.match(kept, /\[branch.main\]\n\tmerge = "refs\/heads\/main"/);
});
