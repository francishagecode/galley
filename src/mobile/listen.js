// Reads the document aloud, with the phone's own voice: what the eye skips, the ear
// hears. The cursor goes along, so a tap in the text is all it takes to put something
// right, and to go on from there.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { h } from "../dom.js";
import { icon } from "./icons.js";
import { toast } from "./sheet.js";
import { languageOf, sentencesOf } from "./spoken.js";

const SPEEDS = [1, 1.25, 1.5, 2, 0.75];
const SPEED_KEY = "galley.speed";
// Given to the voice at a time. It goes on by itself, also with the screen off.
const AHEAD = 200;

const setSpoken = StateEffect.define();
const mark = Decoration.mark({ class: "cm-spoken" });

/** For every editor state: the sentence that's being said. */
export const spokenField = StateField.define({
  create: () => Decoration.none,
  update(marks, tr) {
    // It shows where something's to be put right, until that's being done.
    if (tr.isUserEvent("input") || tr.isUserEvent("delete")) marks = Decoration.none;
    marks = marks.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setSpoken)) continue;
      const { value } = effect;
      marks = value ? Decoration.set(mark.range(value.from, value.to)) : Decoration.none;
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function createListen({ workspace, haptic, onChange }) {
  const { view, project } = workspace;
  const { phone } = window.galley;
  let on = false;
  let playing = false;
  let sentences = [];
  let current = 0;
  let path = null; // of the file they're from
  let end = Infinity; // of what was selected, if anything
  let turn = 0; // so that what a voice still says of the last one is no news
  let speed = Number(localStorage.getItem(SPEED_KEY)) || 1;

  const button = (name, label, action) =>
    h(
      "button",
      {
        type: "button",
        class: "icon-btn",
        "aria-label": label,
        on: { click: () => (haptic(), action()) },
      },
      icon(name),
    );
  const play = button("pause", "Pause", () => (playing ? pause() : resume()));
  play.classList.add("listen-play");
  const speedButton = h("button", { type: "button", class: "icon-btn listen-speed", on: { click: faster } }); // prettier-ignore
  const progress = h("div", { class: "listen-progress", "aria-hidden": "true" });
  const el = h(
    "nav",
    { class: "listen-bar", "aria-label": "Reading aloud" },
    progress,
    button("close", "Stop reading aloud", stop),
    button("previous", "Back a sentence", () => step(-1)),
    play,
    button("next", "On a sentence", () => step(1)),
    speedButton,
  );

  function reflect() {
    document.body.classList.toggle("listening", on);
    play.replaceChildren(icon(playing ? "pause" : "play"));
    play.setAttribute("aria-label", playing ? "Pause" : "Go on");
    speedButton.textContent = `${speed}×`;
    speedButton.setAttribute("aria-label", `Speed: ${speed} times`);
    progress.style.scale = `${sentences.length ? (current + 1) / sentences.length : 0} 1`;
  }

  /** Reads the text again, which may have changed, and finds where the cursor is. */
  function look() {
    const source = view.state.doc.toString();
    sentences = sentencesOf(source, languageOf(source) ?? navigator.language);
    path = workspace.activePath;
    const { head } = view.state.selection.main;
    const next = sentences.findIndex((s) => s.to > head);
    current = next < 0 ? 0 : next; // from the top, when there's nothing after it
  }

  /** Shows the sentence, and puts the cursor there. */
  function show() {
    const { from, to } = sentences[current];
    view.dispatch({ selection: { anchor: from }, effects: setSpoken.of({ from, to }) });
    const box = view.scrollDOM.getBoundingClientRect();
    const at = view.coordsAtPos(from);
    const bottom = view.coordsAtPos(to)?.bottom ?? Infinity;
    if (!at || at.top < box.top + 40 || bottom > box.bottom - 40) {
      view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 90 }) });
    }
    reflect();
  }

  async function say() {
    const run = ++turn;
    playing = true;
    show();
    const main = project.entry && workspace.textOf(project.entry);
    const language = languageOf(view.state.doc.toString()) ?? languageOf(main ?? "");
    try {
      await phone.speak({
        run,
        first: current,
        sentences: sentences
          .slice(current, current + AHEAD)
          .filter((s) => s.from < end)
          .map((s) => s.text),
        speed,
        language: language ?? undefined,
      });
    } catch (e) {
      if (run !== turn) return;
      stop();
      toast(String(e.message ?? e));
    }
  }

  function pause() {
    turn++;
    playing = false;
    phone.hush();
    reflect();
  }

  function resume() {
    look();
    if (sentences.length) say();
    else stop();
  }

  function step(by) {
    if (!playing) look();
    current = Math.max(0, Math.min(sentences.length - 1, current + by));
    end = Infinity;
    if (playing) say();
    else show();
  }

  function faster() {
    haptic();
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {}
    if (playing) say();
    else reflect();
  }

  function start() {
    const { from, to, empty } = view.state.selection.main;
    if (!empty) view.dispatch({ selection: { anchor: from } });
    end = empty ? Infinity : to;
    look();
    if (!sentences.length) return void toast("There's nothing to read aloud yet.");
    view.contentDOM.blur();
    on = true;
    onChange();
    say();
  }

  function stop() {
    if (!on) return;
    on = false;
    pause();
    view.dispatch({ effects: setSpoken.of(null) });
    onChange();
  }

  phone.listen("speech", ({ run, at, state }) => {
    if (run !== turn || !on) return;
    if (path !== workspace.activePath) return stop();
    if (state === "start") {
      current = at;
      show();
    } else if (state === "end") {
      const next = sentences[at + 1];
      if (!next || next.from >= end) return stop();
      current = at + 1;
      say();
    } else {
      pause(); // a call, say, or another app
      if (state === "failed") toast("The phone's voice stopped working.");
    }
  });
  // A tap in the text: something's to be put right there.
  view.contentDOM.addEventListener("focus", () => playing && pause());

  reflect();
  return {
    el,
    start,
    stop,
    get on() {
      return on;
    },
    /** What was typed moves what comes after it. */
    edited({ changes }) {
      if (!on || changes.empty) return;
      for (const s of sentences) {
        s.from = changes.mapPos(s.from, 1);
        s.to = changes.mapPos(s.to, -1);
      }
    },
  };
}
