// A repository's own settings can name programs for Git to run, and running
// `git status` is enough to start some of them. A cloned repository never comes
// with such settings, but a folder someone sent can. So Galley looks for them
// (which runs nothing) before it uses Git in a folder, and asks first when it
// finds any.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

// The filters and hooks `git lfs install` sets up.
const LFS_FILTERS = {
  "filter.lfs.clean": /^git-lfs clean -- %f$/,
  "filter.lfs.smudge": /^git-lfs smudge (--skip )?-- %f$/,
  "filter.lfs.process": /^git-lfs filter-process( --skip)?$/,
};
const LFS_HOOK =
  /^#!\/bin\/sh\ncommand -v git-lfs >\/dev\/null 2>&1 \|\| \{ (printf >&2 "\\n%s\\n\\n"|echo >&2) "[^"`$\\]*(\\n[^"`$\\]*)*"; exit 2; \}\ngit lfs [a-z-]+ "\$@"$/;

const BOOLEAN = /^(true|false|yes|no|on|off|0|1|)$/i;

// Settings that name a program (or, with a test, only do with some values).
// Keys come with the section and name in lower case.
const RUNS_PROGRAMS = [
  [/^core\.(sshcommand|hookspath|editor|pager|askpass|gitproxy|alternaterefscommand)$/],
  [/^core\.fsmonitor$/, (value) => !BOOLEAN.test(value)],
  [/^sequence\.editor$/],
  [/^credential\.(.*\.)?helper$/],
  [/^filter\..*\.(clean|smudge|process)$/, (value, key) => !LFS_FILTERS[key]?.test(value)],
  [/^diff\.(external|.*\.(command|textconv))$/],
  [/^merge\..*\.driver$/],
  [/^gpg\.(.*\.)?(program|defaultkeycommand)$/],
  [/^trailer\..*\.(command|cmd)$/],
  [/^uploadpack\.packobjectshook$/],
  [/^remote\..*\.(uploadpack|receivepack|vcs)$/],
  [/^remote\..*\.(url|pushurl)$/, (value) => !isPlainAddress(value)],
  [/^url\..*\.(insteadof|pushinsteadof)$/],
  [/^submodule\..*\.update$/, (value) => value.startsWith("!")],
  [/^lfs\.(.*\.)?(standalonetransferagent|path|clean|smudge|args)$/],
  [/^protocol\.(.*\.)?allow$/],
];

/**
 * Whether `url` is an ordinary address: not an option, nor the `helper::…` form
 * that has Git run a program to reach it.
 */
export function isPlainAddress(url) {
  return Boolean(url) && !url.startsWith("-") && !/^[\w+.-]+::/.test(url) && !/[\n\0]/.test(url);
}

/** The hooks in `dir` that would run, other than Git LFS's own. */
async function activeHooks(dir) {
  const found = [];
  for (const name of await readdir(dir).catch(() => [])) {
    if (name.endsWith(".sample")) continue;
    const file = path.join(dir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) continue;
    if (process.platform !== "win32" && !(info.mode & 0o111)) continue;
    const text = info.size < 4096 ? await readFile(file, "utf8").catch(() => "") : "";
    if (!LFS_HOOK.test(text.trim())) found.push(name);
  }
  return found;
}

/**
 * What in a repository would run programs of its own, as `{ what, value }`.
 * `config` is the output of `git config --list --show-scope -z`.
 */
export async function findPrograms(config, hooksDir) {
  const found = [];
  const parts = config.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== "local" && parts[i] !== "worktree") continue;
    const newline = parts[i + 1].indexOf("\n");
    const key = newline < 0 ? parts[i + 1] : parts[i + 1].slice(0, newline);
    const value = newline < 0 ? "" : parts[i + 1].slice(newline + 1);
    const hit = RUNS_PROGRAMS.find(([pattern, test]) => {
      return pattern.test(key) && (test ? test(value, key) : value !== "");
    });
    if (hit) found.push({ what: key, value });
  }
  for (const name of await activeHooks(hooksDir)) found.push({ what: `${name} hook`, value: "" });
  return found;
}
