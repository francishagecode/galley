// Find and replace, in one line over the text (two with replacing).
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { h } from "../dom.js";
import { icon } from "./icons.js";

const MOST = 999;

function createPanel(view) {
  const key = (name, label, run, props = {}) =>
    h(
      "button",
      { type: "button", class: "icon-btn", "aria-label": label, on: { click: run }, ...props },
      icon(name),
    );
  const field = (placeholder, props) =>
    h("input", {
      class: "find-field",
      type: "text",
      placeholder,
      "aria-label": placeholder,
      autocapitalize: "off",
      autocomplete: "off",
      spellcheck: false,
      ...props,
    });
  const find = field("Find", { enterkeyhint: "search", "main-field": "true" });
  const replace = field("Replace with", { enterkeyhint: "done" });
  const count = h("span", { class: "find-count", role: "status" });
  const again = h("div", { class: "find-row", hidden: true }, replace);
  const matchCase = h("button", { type: "button", class: "icon-btn is-text", "aria-pressed": "false", "aria-label": "Match case" }, "Aa"); // prettier-ignore
  const more = key("chevron", "Replace", () => {
    again.hidden = !again.hidden;
    more.classList.toggle("is-active", !again.hidden);
    (again.hidden ? find : replace).focus();
  });
  again.append(
    h("button", { type: "button", class: "btn-ghost", on: { click: () => step(replaceNext) } }, "Replace"), // prettier-ignore
    h("button", { type: "button", class: "btn-ghost", on: { click: () => step(replaceAll) } }, "All"), // prettier-ignore
  );
  const dom = h(
    "div",
    { class: "find-panel", on: { keydown: onKey } },
    h(
      "div",
      { class: "find-row" },
      more,
      find,
      count,
      matchCase,
      key("up", "Previous", () => step(findPrevious)),
      key("chevron", "Next", () => step(findNext)),
      key("close", "Close", () => closeSearchPanel(view)),
    ),
    again,
  );

  function step(command) {
    command(view);
    showCount();
  }

  function onKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearchPanel(view);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.target === find) step(e.shiftKey ? findPrevious : findNext);
      else if (e.target === replace) step(replaceNext);
    }
  }

  function commit() {
    const query = new SearchQuery({
      search: find.value,
      replace: replace.value,
      caseSensitive: matchCase.getAttribute("aria-pressed") === "true",
      literal: true,
    });
    if (query.eq(getSearchQuery(view.state))) return;
    view.dispatch({ effects: setSearchQuery.of(query) });
    // To the first match from here, without waiting to be asked.
    if (query.valid) {
      const { from } = view.state.selection.main;
      const next = query.getCursor(view.state, from).next();
      const match = next.done ? query.getCursor(view.state).next() : next;
      if (!match.done) {
        view.dispatch({
          selection: { anchor: match.value.from, head: match.value.to },
          scrollIntoView: true,
          userEvent: "select.search",
        });
      }
    }
    showCount();
  }
  find.addEventListener("input", commit);
  replace.addEventListener("input", commit);
  matchCase.addEventListener("click", () => {
    const on = matchCase.getAttribute("aria-pressed") !== "true";
    matchCase.setAttribute("aria-pressed", String(on));
    matchCase.classList.toggle("is-active", on);
    commit();
  });

  function showCount() {
    const query = getSearchQuery(view.state);
    if (!query.valid) return void (count.textContent = "");
    const { from } = view.state.selection.main;
    let total = 0;
    let at = 0;
    for (const match of query.getCursor(view.state)) {
      total++;
      if (match.from === from) at = total;
      if (total === MOST) break;
    }
    count.textContent = total ? `${at || "–"}/${total}${total === MOST ? "+" : ""}` : "None";
    count.classList.toggle("is-none", !total);
  }

  return {
    dom,
    top: true,
    mount() {
      const query = getSearchQuery(view.state);
      find.value = query.search;
      replace.value = query.replace;
      showCount();
      find.focus();
      find.select();
      window.galley.phone.keyboard(true);
    },
    update(update) {
      if (update.docChanged) showCount();
    },
  };
}

export const phoneSearch = () => search({ top: true, createPanel });
