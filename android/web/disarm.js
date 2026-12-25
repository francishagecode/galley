// Git runs what a repository's settings tell it to: hooks, filters, monitors. In one
// that came from elsewhere, those may be anybody's. What comes in keeps its versions,
// branches and remotes, and nothing that could run something.
import path from "node:path";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";

const HARMLESS = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|autocrlf|eol)$/,
  /^extensions\.(objectformat|refstorage)$/,
  /^user\.(name|email)$/,
  /^remote\.[^\n]+\.(url|pushurl|fetch|tagopt)$/,
  /^branch\.[^\n]+\.(remote|merge|rebase)$/,
  /^submodule\.[^\n]+\.(url|active)$/,
  /^lfs\.(repositoryformatversion|url)$/,
];
// What `git lfs install` puts there.
const LFS = {
  "filter.lfs.clean": "git-lfs clean -- %f",
  "filter.lfs.smudge": "git-lfs smudge -- %f",
  "filter.lfs.process": "git-lfs filter-process",
  "filter.lfs.required": "true",
};

/** The settings in a config file, as `[section, name, key, value]`. */
function settingsOf(text) {
  const settings = [];
  let section = "";
  let name = null;
  for (const line of text.replace(/\\\r?\n/g, "").split("\n")) {
    const header = /^\s*\[([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]/.exec(line);
    if (header) {
      section = header[1].toLowerCase();
      name = header[2]?.replace(/\\(.)/g, "$1") ?? null;
    }
    const setting = /^\s*([a-z][\w-]*)\s*(?:=(.*))?$/i.exec(header ? line.slice(header[0].length) : line); // prettier-ignore
    if (!setting) continue;
    // Up to a comment, if there's one.
    const value = /^(?:"(?:[^"\\]|\\.)*"|[^"\\#;]|\\.)*/.exec(setting[2] ?? "true")[0].trim();
    const plain = value.replace(/\\(.)|"/g, (_, c) => ({ n: "\n", t: "\t" })[c] ?? c ?? "");
    settings.push([section, name, setting[1].toLowerCase(), plain]);
  }
  return settings;
}

/** A config file with only what's harmless in `text`, written anew. */
export function harmless(text) {
  const quoted = (value) =>
    `"${value.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;
  return settingsOf(text)
    .filter(([section, name, key, value]) => {
      const full = [section, name, key].filter((part) => part !== null).join(".");
      return HARMLESS.some((known) => known.test(full)) || LFS[full] === value;
    })
    .map(([section, name, key, value]) => {
      const header = name === null ? section : `${section} ${quoted(name)}`;
      return `[${header}]\n\t${key} = ${quoted(value)}\n`;
    })
    .join("");
}

/** Makes every repository in the folder harmless: Git finds its own way to some. */
export async function disarm(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const has = (name) => entries.some((entry) => entry.name === name);
  let inside = entries;
  // What Git takes for a repository, whatever its name.
  if (has("HEAD")) {
    const gone = ["hooks", "worktrees", "commondir", "config.worktree"];
    for (const name of gone) await rm(path.join(dir, name), { recursive: true, force: true });
    if (has("config")) {
      const config = path.join(dir, "config");
      await writeFile(config, harmless(await readFile(config, "utf8")));
    }
    inside = entries.filter(({ name }) => !gone.includes(name) && name !== "objects");
  }
  for (const entry of inside) if (entry.isDirectory()) await disarm(path.join(dir, entry.name));
}
