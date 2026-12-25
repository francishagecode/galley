// Starting programs, for git-run.js. This is the one part of the Git integration
// that depends on where Galley runs: on Android, where there's no Node, Vite
// puts android/web/spawn.js in its place.
import { spawn } from "node:child_process";
import os from "node:os";
import { GitError } from "./git-error.js";

const MAX_OUTPUT = 128 * 1024 * 1024;

/** See `run` in git-run.js. */
export function spawnProgram(bin, args, { cwd = os.homedir(), env, input, onStderr, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new GitError("cancelled", "Cancelled."));
    const child = spawn(bin, args, {
      cwd,
      env,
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
        e.code === "ENOENT" ? new GitError("no-git", "Git isn't installed on this device.") : e,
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
