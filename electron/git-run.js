// Running the system's Git: finding it, starting it, and turning what it prints
// when it fails into something to show (and act on) in the UI.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// `git switch`, `git restore` and `--pathspec-from-file` all work from here on.
export const MIN_GIT = [2, 28];

const MAX_OUTPUT = 128 * 1024 * 1024;

/**
 * A failed Git operation. `code` says what kind, for the UI to offer a way on;
 * `detail` is Git's own output.
 */
export class GitError extends Error {
  constructor(code, message, info = {}) {
    super(message);
    this.code = code;
    Object.assign(this, info);
  }
}

/** The environment Git runs in: no prompts it can't show, and English to parse. */
export function gitEnv(extra = {}) {
  const env = { ...process.env };
  // Left over when Galley was itself started from a Git hook or alias.
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_PREFIX",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
    "GIT_NAMESPACE",
    "GIT_LITERAL_PATHSPECS",
  ]) {
    delete env[name];
  }
  if (process.platform === "darwin") {
    // An app started from the Finder doesn't get the shell's PATH.
    env.PATH = [env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":");
  }
  // An AppImage's own libraries aren't for other programs.
  if (env.APPDIR && env.LD_LIBRARY_PATH) {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH.split(":")
      .filter((dir) => dir && !dir.startsWith(env.APPDIR))
      .join(":");
    if (!env.LD_LIBRARY_PATH) delete env.LD_LIBRARY_PATH;
  }
  return Object.assign(env, {
    LC_ALL: "en_US.UTF-8",
    LANG: "en_US.UTF-8",
    LANGUAGE: "en",
    GIT_PAGER: "cat",
    GIT_EDITOR: "true",
    GIT_SEQUENCE_EDITOR: "true",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GIT_LFS_FORCE_PROGRESS: "1",
    ...extra,
  });
}

/** Where Git might be, best first. */
function gitCandidates() {
  if (process.platform !== "win32") return ["git"];
  const roots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
  ];
  const installed = roots.filter(Boolean).map((dir) => path.join(dir, "Git", "cmd", "git.exe"));
  return ["git", ...installed.filter((file) => existsSync(file))];
}

/**
 * Runs a program to its end. Resolves to `{ code, stdout, stderr }` with
 * `stdout` a Buffer, whatever the exit code; rejects only when it can't be
 * started or was cancelled.
 */
export function run(bin, args, { cwd = os.homedir(), env, input, onStderr, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new GitError("cancelled", "Cancelled."));
    const child = spawn(bin, args, {
      cwd,
      env: env ?? gitEnv(),
      windowsHide: true,
      // Its own session, so ssh can't sit waiting on a terminal Galley was
      // started from, and so its helpers can be ended along with it.
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let size = 0;
    let failure = null;
    const stop = (error) => {
      failure ??= error;
      try {
        if (process.platform === "win32") child.kill();
        else process.kill(-child.pid, "SIGTERM");
      } catch {}
    };
    const onAbort = () => stop(new GitError("cancelled", "Cancelled."));
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) stop(new GitError("too-large", "That's too large to show."));
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      err.push(chunk);
      onStderr?.(chunk.toString("utf8"));
    });
    child.on("error", (e) => {
      signal?.removeEventListener("abort", onAbort);
      reject(
        e.code === "ENOENT" ? new GitError("no-git", "Git isn't installed on this computer.") : e,
      );
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (failure) reject(failure);
      else {
        resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8") });
      }
    });
    child.stdin.on("error", () => {}); // it may not read its input
    child.stdin.end(input ?? "");
  });
}

/**
 * Finds Git (and Git LFS). Resolves to `{ bin, version, lfs }`, or
 * `{ bin: null, version }` when it's missing or (with its version) too old.
 */
export async function findGit() {
  let tooOld = null;
  for (const bin of gitCandidates()) {
    if (process.platform === "darwin") {
      // Without the developer tools, macOS's /usr/bin/git only offers to
      // install them; asking for its version would bring that dialog up.
      const which = await run("which", ["git"]).catch(() => null);
      if (which?.stdout.toString().trim() === "/usr/bin/git") {
        const tools = await run("xcode-select", ["-p"]).catch(() => null);
        if (tools?.code !== 0) continue;
      }
    }
    const result = await run(bin, ["--version"]).catch(() => null);
    const version = /(\d+)\.(\d+)[.\d]*/.exec(result?.stdout.toString() ?? "");
    if (!version) continue;
    const [major, minor] = [Number(version[1]), Number(version[2])];
    if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])) {
      tooOld ??= version[0];
      continue;
    }
    const lfs = await run(bin, ["lfs", "version"]).catch(() => null);
    return { bin, version: version[0], lfs: lfs?.code === 0 };
  }
  return { bin: null, version: tooOld, lfs: false };
}

/** Takes user names and passwords out of addresses in `text`. */
export const redact = (text) => text.replace(/(\w+:\/\/)[^/@\s'"]+@/g, "$1");

// What Git (or the server) says → the kind of problem, and what to tell the
// user. The first match counts, so the more particular ones come first.
const PROBLEMS = [
  [/dubious ownership/, "ownership", "This folder belongs to another user of this computer."],
  [
    /GH001|exceeds GitHub's file size limit|file size limit/i,
    "too-big",
    "A file is too large for the server. GitHub takes files up to 100 MB unless they're in Git LFS.",
  ],
  [
    /exceeded its LFS (budget|quota)|over its data quota|LFS budget/i,
    "lfs-quota",
    "The server's Git LFS storage or bandwidth for this repository is used up.",
  ],
  [
    /protected branch|GH006|GH013|hook declined/i,
    "refused",
    "The server doesn't accept commits on this branch. Make a new branch and push that instead.",
  ],
  [
    /REMOTE HOST IDENTIFICATION HAS CHANGED/,
    "host-changed",
    "The server isn't the one this computer connected to before, so nothing was sent.",
  ],
  [/Host key verification failed/i, "host-unknown", "This computer hasn't connected there before."],
  [
    /Permission denied \([^)]*(publickey|password|keyboard)/i,
    "ssh-key",
    "The server didn't accept this computer's SSH key. Add the key to your account there, or use the repository's https:// address.",
  ],
  [
    /could not read (Username|Password)|Authentication failed|Access denied|Invalid username or|terminal prompts disabled|returned error: 40[13]|Permission to \S+ denied|Authentication required|Authorization error|Credentials for .* not found/i,
    "auth",
    "You need to sign in.",
  ],
  [
    /Could not resolve host|Failed to connect|Couldn't connect|Connection (timed out|refused|reset)|Network is unreachable|Operation timed out|No route to host|Temporary failure in name resolution|network is down/i,
    "offline",
    "Couldn't reach the server. Check your internet connection and try again.",
  ],
  [
    /Repository not found|repository '.*' does not exist|does not appear to be a git repository|repository '.*' not found|returned error: 404/i,
    "not-found",
    "There's no repository at that address, or your account can't see it.",
  ],
  [
    /\[rejected\]|non-fast-forward|fetch first/,
    "rejected",
    "There are newer commits on the server. Get those first.",
  ],
  [
    /would be overwritten by|commit your changes or stash them|Please move or remove them/,
    "dirty",
    "That would replace changes you haven't committed.",
  ],
  [
    /refusing to merge unrelated histories/,
    "unrelated",
    "The two histories have nothing in common, so they can't be merged. Is it the right repository?",
  ],
  [
    /\.lock': File exists|Another git process seems to be running/,
    "locked",
    "Git is busy with this project in another program. Try again in a moment.",
  ],
  [/is not fully merged/, "unmerged", "It has commits that aren't in any other branch."],
  [/a branch named .* already exists|tag .* already exists/, "exists", "That name is taken."],
  [/is not a valid (branch|tag) name|is not a valid ref/i, "bad-name", "Git can't use that name."],
  [
    /gpg failed to sign|failed to sign the data|Couldn't (load|find) .*key/i,
    "signing",
    "Git is set up to sign commits here, and signing failed.",
  ],
  [
    /git-lfs.*(not found|No such file)|'lfs' is not a git command/i,
    "no-lfs",
    "Git LFS is missing.",
  ],
  [/unable to write|No space left on device/i, "disk", "The disk is full or can't be written to."],
];

/** The files Git lists (indented by a tab) in a message about overwriting them. */
const listedFiles = (stderr) => [...stderr.matchAll(/^\t(.+)$/gm)].map((m) => m[1]);

/** A GitError for a command that failed, from what it printed. */
export function explain(result, info = {}) {
  const output = redact(
    [result.stderr, result.stdout?.toString("utf8")].filter(Boolean).join("\n"),
  );
  const detail = output
    .split(/\r|\n/)
    .filter((line) => line.trim() && !/\d+% \(/.test(line))
    .slice(-40)
    .join("\n")
    .trim();
  for (const [pattern, code, message] of PROBLEMS) {
    if (!pattern.test(output)) continue;
    const files = code === "dirty" ? listedFiles(output) : undefined;
    return new GitError(code, message, { detail, files, ...info });
  }
  const line = /^(?:fatal|error|remote: error): (.+)$/m.exec(detail)?.[1];
  return new GitError("failed", line ?? detail.split("\n").pop() ?? "Git failed.", {
    detail,
    ...info,
  });
}

const PHASES = {
  "Counting objects": "Preparing",
  "Compressing objects": "Preparing",
  "Receiving objects": "Downloading",
  "Resolving deltas": "Unpacking",
  "Writing objects": "Uploading",
  "Updating files": "Writing files",
  "Filtering content": "Downloading media",
  "Downloading LFS objects": "Downloading media",
  "Uploading LFS objects": "Uploading media",
};

/** Reads Git's progress lines as they come: `onProgress({ label, percent })`. */
export function progressReader(onProgress) {
  let last = "";
  return (chunk) => {
    for (const [, phase, percent] of chunk.matchAll(/([A-Z][A-Za-z ]+):\s+(\d+)%/g)) {
      const label = PHASES[phase.trim()];
      if (!label || last === label + percent) continue;
      last = label + percent;
      onProgress({ label, percent: Number(percent) });
    }
  };
}
