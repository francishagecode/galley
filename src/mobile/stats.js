// How much there is, and how much of it was written today.
import { h } from "../dom.js";
import { openSheet } from "./sheet.js";

const KEY = "galley.words.v1";
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;
// Scripts without spaces between words: a character counts as one.
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/** The text a reader would see in `source`, roughly: no code, comments or math. */
export function proseOf(source) {
  return source
    .replace(/^\s*```[\s\S]*?^\s*```\s*$/gm, " ")
    .replace(/https?:\/\/\S+/g, " x ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/^\s*#(?:let|set|show|import|include)\b[^\n]*(?:\n[ \t)\]}][^\n]*)*/gm, " ")
    .replace(/\$[^$]*\$/g, " x ")
    .replace(/<[\p{L}\p{N}_:.-]+>/gu, " ")
    .replace(/#[\p{L}_][\p{L}\p{N}_.-]*(?:\((?:[^()"]|"[^"]*"|\((?:[^()"]|"[^"]*")*\))*\))?/gu, " ")
    .replace(/`+[^`]*`+/g, " x ");
}

export function countWords(source) {
  const prose = proseOf(source);
  const each = prose.match(CJK)?.length ?? 0;
  return each + (prose.replace(CJK, " ").match(WORD)?.length ?? 0);
}

const dayOf = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** How many days in a row there was something written, today or up to yesterday. */
export function streakOf(days, today = new Date()) {
  const date = new Date(today);
  let streak = 0;
  if (!(days[dayOf(date)] > 0)) date.setDate(date.getDate() - 1);
  while (days[dayOf(date)] > 0) {
    streak++;
    date.setDate(date.getDate() - 1);
  }
  return streak;
}

export function createStats({ workspace, onChange }) {
  const { view, settings } = workspace;
  let days = {};
  try {
    days = JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {}
  let words = 0;
  let timer = null;
  let ownEdits = false; // since the last count

  function save() {
    // A year is plenty for a streak.
    const kept = Object.entries(days).sort().slice(-400);
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
    } catch {}
  }

  /** Counts the words of the open file; what was typed since goes on today's. */
  function count() {
    clearTimeout(timer);
    timer = null;
    const now = countWords(view.state.doc.toString());
    if (ownEdits) {
      const today = dayOf(new Date());
      days[today] = Math.max(0, (days[today] ?? 0) + now - words);
      save();
    }
    words = now;
    ownEdits = false;
    onChange();
  }

  return {
    get words() {
      return words;
    },
    get today() {
      return days[dayOf(new Date())] ?? 0;
    },
    get streak() {
      return streakOf(days);
    },
    /** Another file is in the editor: what it has wasn't written now. */
    reset() {
      ownEdits = false;
      count();
    },
    edited({ typed }) {
      if (typed) ownEdits = true;
      else if (!ownEdits) return void this.reset();
      clearTimeout(timer);
      timer = setTimeout(count, 700);
    },
    /** Counts now what would be counted in a moment. */
    settle: () => timer && count(),
    show() {
      this.settle();
      const { main } = view.state.selection;
      const text = view.state.doc.toString();
      const selected = main.empty ? 0 : countWords(view.state.sliceDoc(main.from, main.to));
      const minutes = Math.max(1, Math.round(words / 230));
      const goal = settings.dailyGoal;
      const pages = document.getElementById("preview").childElementCount;
      const fact = (value, label) => h("div", { class: "fact" }, h("b", {}, value), h("span", {}, label)); // prettier-ignore
      const n = (value) => value.toLocaleString();
      openSheet({
        title: "Words",
        body: [
          h(
            "div",
            { class: "goal" },
            h("div", { class: "goal-text" }, h("b", {}, n(this.today)), ` ${goal ? `of ${n(goal)} ` : ""}words today`), // prettier-ignore
            goal > 0 && h("progress", { max: goal, value: Math.min(goal, this.today) }),
            this.streak > 1 && h("p", { class: "sheet-hint" }, `${this.streak} days in a row.`),
          ),
          h(
            "div",
            { class: "facts" },
            fact(n(words), "in this file"),
            selected > 0 && fact(n(selected), "selected"),
            fact(n(text.length), "characters"),
            fact(`${minutes} min`, "to read"),
            pages > 0 && fact(n(pages), pages === 1 ? "page" : "pages"),
          ),
        ],
      });
    },
  };
}
