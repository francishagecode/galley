// Editing commands, on text with the selection marked: "|" is the cursor, and
// "«" and "»" are around a selection.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import {
  changeCase,
  continueList,
  joinLines,
  leaveItem,
  openBlock,
  sortLines,
  spaceEquation,
  tidyEnds,
  toggleHeading,
  toggleList,
  toggleWrap,
  unspaceEquation,
} from "../src/editing.js";
import { typstLanguage } from "../src/typst-language.js";

function stateOf(marked) {
  const at = marked.indexOf("|");
  const from = marked.indexOf("«");
  const doc = marked.replace(/[|«»]/g, "");
  const selection =
    from >= 0
      ? EditorSelection.range(from, marked.indexOf("»") - 1)
      : EditorSelection.cursor(Math.max(0, at));
  return EditorState.create({ doc, selection, extensions: [typstLanguage] });
}

function textOf(state) {
  const { from, to, empty } = state.selection.main;
  const doc = state.doc.toString();
  if (empty) return `${doc.slice(0, from)}|${doc.slice(from)}`;
  return `${doc.slice(0, from)}«${doc.slice(from, to)}»${doc.slice(to)}`;
}

function run(marked, command, ...args) {
  const tr = command(stateOf(marked), ...args);
  return tr && textOf(tr.state);
}

/** `command` turns `a` into `b`, and `b` back into `a`. */
function toggles(a, b, command, ...args) {
  assert.equal(run(a, command, ...args), b);
  assert.equal(run(b, command, ...args), a);
}

describe("bold, italic and the like", () => {
  it("go around the selection, and off again", () => {
    toggles("one «two» three", "one *«two»* three", toggleWrap, "*", "*");
    toggles("one «two» three", "one #strike[«two»] three", toggleWrap, "#strike[", "]");
  });

  it("come off when the selection includes them", () => {
    assert.equal(run("one «*two*» three", toggleWrap, "*", "*"), "one «two» three");
  });

  it("take the word at the cursor when nothing is selected", () => {
    toggles("one tw|o three", "one *tw|o* three", toggleWrap, "*", "*");
    toggles("one tw|o three", "one _tw|o_ three", toggleWrap, "_", "_");
  });

  it("leave the cursor inside when there's no word", () => {
    toggles("one | three", "one *|* three", toggleWrap, "*", "*");
  });
});

describe("headings", () => {
  it("go on, change level and come off", () => {
    toggles("Ti|tle", "== Ti|tle", toggleHeading, 2);
    assert.equal(run("= Ti|tle", toggleHeading, 3), "=== Ti|tle");
  });

  it("start on an empty line", () => {
    assert.equal(run("|", toggleHeading, 1), "= |");
  });
});

describe("lists", () => {
  it("go on every selected line but the blank ones", () => {
    assert.equal(run("«a\n\n  b»", toggleList, "-"), "- «a\n\n  - b»");
    assert.equal(run("«- a\n- b»", toggleList, "+"), "«+ a\n+ b»");
  });

  it("come off when every line has them", () => {
    assert.equal(run("- a|", toggleList, "-"), "a|");
  });

  it("carry on with Enter", () => {
    assert.equal(run("- a|", continueList), "- a\n- |");
    assert.equal(run("  + a| b", continueList), "  + a\n  + |b");
    assert.equal(run("9. a|", continueList), "9. a\n10. |");
    assert.equal(run("/ Term: a|", continueList), "/ Term: a\n/ |");
  });

  it("end with Enter in an empty item", () => {
    assert.equal(run("- a\n- |", continueList), "- a\n|");
    assert.equal(run("- a\n  - |", continueList), "- a\n- |");
    assert.equal(run("1. a\n   - b\n   - |", continueList), "1. a\n   - b\n2. |");
  });

  it("count on", () => {
    assert.equal(
      run("1. a|\n   more\n   1. x\n2. b\n\n3. c\n5. d", continueList),
      "1. a\n2. |\n   more\n   1. x\n3. b\n\n4. c\n5. d",
    );
    assert.equal(run("  8. a|\n  9. b\n9. c", continueList), "  8. a\n  9. |\n  10. b\n9. c");
    assert.equal(run("1. a|\ntext\n2. b", continueList), "1. a\n2. |\ntext\n2. b");
    assert.equal(run("1. a|\n1. b", continueList), "1. a\n2. |\n1. b");
  });

  it("end with Backspace too", () => {
    assert.equal(run("- a\n  - |", leaveItem), "- a\n- |");
    assert.equal(run("- |", leaveItem), "|");
    for (const not of ["- a|", "-|", "|- ", "```\n- |\n```", "a |"]) {
      assert.equal(run(not, leaveItem), null, not);
    }
  });

  it("leave Enter alone elsewhere", () => {
    assert.equal(run("text|", continueList), null);
    assert.equal(run("|- a", continueList), null);
    assert.equal(run("```\n- a|\n```", continueList), null);
    assert.equal(run("#let x = 1\n- «a»", continueList), null);
  });
});

describe("lines", () => {
  it("join the next, or all that are selected", () => {
    assert.equal(run("one|\n  two\nthree", joinLines), "one| two\nthree");
    assert.equal(run("a «one \n\ntwo\nthree\n»four", joinLines), "a «one two three\n»four");
    assert.equal(run("one\ntwo|", joinLines), null);
    assert.equal(run("|\ntwo", joinLines), "|two");
    assert.equal(run("«\n  \n  two\n \n»x", joinLines), "«two\n»x");
  });

  it("are sorted as people would, and back", () => {
    const sorted = "x\n«- a2\n- ä3\n- a10»\nb";
    assert.equal(run("x\n- «a10\n- ä3\n- a2\n»b", sortLines), sorted);
    assert.equal(run(sorted, sortLines), "x\n«- a10\n- ä3\n- a2»\nb");
    assert.equal(run("on|e\ntwo", sortLines), null);
  });
});

describe("the ends of lines", () => {
  it("lose their spaces, but not in raw text and strings", () => {
    assert.equal(run("|a  \nb\t\n  \n\nc", tidyEnds), "|a\nb\n\n\nc\n");
    assert.equal(run("|a \\  \nb\n", tidyEnds), "|a \\\nb\n");
    assert.equal(run("```\na  \n```  \nb|", tidyEnds), "```\na  \n```\nb|\n");
    assert.equal(run('#f("a  \nb")|\n', tidyEnds), null);
    assert.equal(run("|a\nb\n", tidyEnds), null);
    assert.equal(run("|", tidyEnds), null);
    // There's more to come at the cursor, and "- " would be no list without its space.
    assert.equal(run("a  |  \n", tidyEnds), "a  |\n");
    assert.equal(run("b  \n- |\n", tidyEnds), "b\n- |\n");
  });
});

describe("upper and lower case", () => {
  it("is for the word at the cursor or what's selected, and only for text", () => {
    assert.equal(run("the wo|rd", changeCase, "upper"), "the WO|RD");
    assert.equal(
      run("«a *straße* #emph(x: f(1))[in] $x$ `r` @fig-a <b> \\n»", changeCase, "upper"),
      "«A *STRASSE* #emph(x: f(1))[IN] $x$ `r` @fig-a <b> \\n»",
    );
    assert.equal(run("«THE End»", changeCase, "lower"), "«the end»");
    assert.equal(run("«it's an über-idea»", changeCase, "title"), "«It's An Über-Idea»");
    assert.equal(run("«UP»", changeCase, "upper"), null);
    assert.equal(run("a  |  b", changeCase, "upper"), null);
  });

  it("leaves code as it is, unless that's all that's selected", () => {
    const code = [
      '#set text(font: "x", size: 1em)',
      '#include "part.typ"',
      '#import "a.typ": b as c',
      "#let it = if x { y } else [z]".replace("[z]", "2"),
      "#show heading: it => it",
      '#figure(image("My photo (1).png", alt: f(g(h(1)))))',
      "https://typst.app/docs",
    ];
    for (const line of code) {
      assert.equal(run(`«a ${line}\nb»`, changeCase, "upper"), `«A ${line}\nB»`);
    }
    assert.equal(run('#f("«one»")', changeCase, "upper"), '#f("«ONE»")');
  });

  it("does it once for all the cursors in a word", () => {
    const state = EditorState.create({
      doc: "big word",
      selection: EditorSelection.create([
        EditorSelection.cursor(0),
        EditorSelection.cursor(2),
        EditorSelection.range(5, 6),
        EditorSelection.cursor(8),
      ]),
      extensions: [typstLanguage, EditorState.allowMultipleSelections.of(true)],
    });
    const next = changeCase(state, "upper").state;
    assert.equal(next.doc.toString(), "BIG WORD");
    assert.deepEqual(
      next.selection.ranges.map(({ from, to }) => [from, to]),
      [[0, 0], [2, 2], [5, 6], [8, 8]], // prettier-ignore
    );
  });
});

describe("things with two ends", () => {
  it("a space in an empty equation is on both sides, and goes from both", () => {
    assert.equal(run("a $|$ b", spaceEquation), "a $ | $ b");
    assert.equal(run("a $ | $ b", unspaceEquation), "a $|$ b");
    // Between two equations, in one with something in it, and in raw text.
    assert.equal(run("$x$|$y$", spaceEquation), null);
    assert.equal(run("$x|$", spaceEquation), null);
    assert.equal(run("`$|$`", spaceEquation), null);
    assert.equal(run("$x$ | $y$", unspaceEquation), null);
    assert.equal(run("|", spaceEquation), null);
  });

  it("Enter puts an empty equation on lines of its own", () => {
    assert.equal(run("- a\n  $|$", openBlock), "- a\n  $\n    |\n  $");
  });

  it("Enter after an opening fence closes the block, unless it's closed", () => {
    assert.equal(run("```typ|", openBlock), "```typ\n|\n```");
    assert.equal(run("  ````|\nb\n```\nc\n```", openBlock), "  ````\n  |\n  ````\nb\n```\nc\n```");
    assert.equal(run("```typ|\na\n```", openBlock), null);
    assert.equal(run("```\na\n```|", openBlock), null);
    assert.equal(run("``` a|", openBlock), null);
  });
});
