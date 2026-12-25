/** The languages there are dictionaries for, which are known once spelling is checked. */

let languages = [];

export const setLanguages = (codes) => (languages = codes);

const names = new Intl.DisplayNames(undefined, { type: "language" });

/** What the language with this code is called. */
export function languageName(code) {
  try {
    return names.of(code);
  } catch {
    return code; // not a language's, from a file of settings that was edited
  }
}

/** Fills a `<select>` with `first`, for "", and the languages; `value` is the one chosen. */
export function fillLanguages(select, first, value) {
  const codes = languages.includes(value) || !value ? languages : [value, ...languages];
  const options = codes.map((code) => new Option(languageName(code), code));
  options.sort((a, b) => a.text.localeCompare(b.text));
  select.replaceChildren(new Option(first, ""), ...options);
  select.value = value;
}
