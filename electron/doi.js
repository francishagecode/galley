// What doi.org knows about a publication. Only asked when someone looks one up.

const MOST = 1_000_000; // characters; an entry has a few hundred
const PATIENCE = 20_000; // ms

/** The BibTeX of the publication with that DOI; throws what to tell if there's none. */
export async function lookUpDoi(doi, fetch) {
  let response;
  try {
    const signal = AbortSignal.timeout(PATIENCE);
    const headers = { Accept: "application/x-bibtex; charset=utf-8" };
    const url = `https://doi.org/${encodeURI(doi).replace(/[?#]/g, encodeURIComponent)}`;
    response = await fetch(url, { headers, signal });
  } catch (e) {
    const late = e.name === "TimeoutError";
    const why = late ? "It didn't answer in time." : "Is there a connection to the internet?";
    throw new Error(`Couldn't reach doi.org. ${why}`, { cause: e });
  }
  if (response.status === 404) throw new Error(`doi.org doesn't know “${doi}”.`);
  if (!response.ok) throw new Error(`doi.org answered with an error (${response.status}).`);
  const text = await response.text();
  if (!/^\s*@\w+\s*\{/.test(text) || text.length > MOST) {
    throw new Error("doi.org has this publication, but not in a way a bibliography can use.");
  }
  return text;
}
