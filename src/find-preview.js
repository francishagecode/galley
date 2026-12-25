// Finds text on the pages of the preview, which can have what no file has as it's
// shown: "Figure 3", a citation, or what code makes.

import { h, iconButton } from "./dom.js";

/**
 * Which of `matches` to go to from `place` (`{ page, y }`): the first at or after it,
 * or the very first when there's none.
 */
export function matchFrom(matches, { page, y }) {
  const index = matches.findIndex(
    (match) => match.page > page || (match.page === page && match.rects[0]?.[1] >= y - 1),
  );
  return Math.max(0, index);
}

/**
 * A bar at the top of `pane` to find with. `pages` has the pages' elements. `find(query)`
 * resolves to `{ total, matches }` (see engine/src/find.rs), `reveal(page, rect)` brings a
 * match into view, `place()` says what's in view (`{ page, y }`), and `onClose()` is called
 * when the bar goes, if it had the keyboard.
 */
export function createPreviewFind({ pane, pages, find, reveal, place, onClose }) {
  const input = h("input", {
    type: "text",
    class: "preview-find-input",
    placeholder: "Find on the pages",
    spellcheck: false,
    "aria-label": "Find on the pages",
    on: { input: () => search({ show: true }) },
  });
  const count = h("span", { class: "preview-find-count", role: "status" });
  const back = iconButton("up", "Previous", () => step(-1));
  const next = iconButton("chevron", "Next", () => step(1));
  const bar = h(
    "div",
    { class: "preview-find", role: "search", on: { keydown: onKeyDown } },
    input,
    count,
    back,
    next,
    iconButton("close", "Close", () => close()),
  );

  let found = { total: 0, matches: [] };
  let current = 0;
  let from = null; // where looking began, or the match that was gone to
  let asking = false;
  let again = null; // what to ask once there's an answer, if it's outdated by then

  function onKeyDown(e) {
    if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape") close();
    else return;
    e.preventDefault();
  }

  async function search({ show }) {
    if (asking) {
      again = { show: show || again?.show };
      return;
    }
    const query = input.value;
    asking = true;
    const answer = query.trim() ? await find(query).catch(() => null) : null;
    asking = false;
    if (!bar.isConnected) return;
    if (again) {
      const options = { show: show || again.show };
      again = null;
      return search(options);
    }
    found = answer ?? { total: 0, matches: [] };
    current = matchFrom(found.matches, from);
    draw();
    if (show) showCurrent();
  }

  function draw() {
    clearMarks();
    found.matches.forEach(({ page, rects }, index) => {
      const slot = pages.children[page];
      const width = Number(slot?.dataset.vbWidth);
      const height = Number(slot?.dataset.vbHeight);
      if (!width || !height) return;
      for (const [x, y, w, h_] of rects) {
        const mark = h("div", { class: "page-match" });
        mark.dataset.match = index;
        mark.style.left = `${(x / width) * 100}%`;
        mark.style.top = `${(y / height) * 100}%`;
        mark.style.width = `${(w / width) * 100}%`;
        mark.style.height = `${(h_ / height) * 100}%`;
        slot.append(mark);
      }
    });
    markCurrent();
  }

  function markCurrent() {
    for (const mark of pages.querySelectorAll(".page-match.is-current")) {
      mark.classList.remove("is-current");
    }
    for (const mark of pages.querySelectorAll(`.page-match[data-match="${current}"]`)) {
      mark.classList.add("is-current");
    }
    const { total } = found;
    const none = input.value.trim() ? "Not found" : "";
    count.textContent = total
      ? `${(current + 1).toLocaleString()} of ${total.toLocaleString()}`
      : none;
    bar.classList.toggle("is-empty", none !== "" && !total);
    back.disabled = next.disabled = !total;
  }

  function clearMarks() {
    for (const mark of pages.querySelectorAll(".page-match")) mark.remove();
  }

  function showCurrent() {
    const match = found.matches[current];
    if (match?.rects.length) reveal(match.page, match.rects[0]);
  }

  function step(by) {
    const { length } = found.matches;
    if (!length) return;
    current = (current + by + length) % length;
    const { page, rects } = found.matches[current];
    from = { page, y: rects[0]?.[1] ?? 0 };
    markCurrent();
    showCurrent();
  }

  function close() {
    if (!bar.isConnected) return;
    const hadFocus = bar.contains(bar.ownerDocument.activeElement);
    clearMarks();
    bar.remove();
    if (hadFocus) onClose();
  }

  return {
    open() {
      if (!bar.isConnected) {
        from = place();
        pane.append(bar);
        search({ show: false });
      }
      input.focus();
      input.select();
    },
    close,
    /** The pages changed, and what's on them may be elsewhere. */
    refresh() {
      if (bar.isConnected) search({ show: false });
    },
  };
}
