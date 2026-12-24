// Starting programs on Android: this takes the place of host/spawn.js (see
// android/vite.config.js), and Rust does it (android/native/src/programs.rs).
import { Buffer } from "buffer/";
import { GitError } from "../../host/git-error.js";
import { call, fromBase64, toBase64 } from "./native.js";

let lastRun = Math.floor(Math.random() * 2 ** 30); // see `lastId` in native.js

/** See `run` in host/git-run.js. */
export async function spawnProgram(bin, args, { cwd, env, input, onStderr, signal } = {}) {
  const cancelled = () => new GitError("cancelled", "Cancelled.");
  if (signal?.aborted) throw cancelled();
  const run = ++lastRun;
  const stop = () => call("programs.stop", { run });
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = await call(
      "programs.run",
      {
        run,
        bin,
        args,
        cwd: cwd ?? process.env.HOME,
        env,
        input: input ? toBase64(Buffer.from(input)) : "",
        progress: Boolean(onStderr),
      },
      { onEvent: onStderr },
    );
    if (signal?.aborted) throw cancelled();
    return {
      code: result.code,
      stdout: Buffer.from(fromBase64(result.stdout).buffer),
      stderr: result.stderr,
    };
  } catch (e) {
    if (signal?.aborted) throw cancelled();
    if (e.code === "E2BIG") throw new GitError("too-large", e.message);
    if (e.code === "ENOENT") throw new GitError("no-git", "Git isn't part of this build.");
    throw e;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
