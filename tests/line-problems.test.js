import assert from "node:assert/strict";
import { test } from "node:test";
import { setDiagnostics } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { lineProblems } from "../src/line-problems.js";

test("each line says its worst problem, and how many more there are", () => {
  const state = EditorState.create({ doc: "one two\nthree\nfour" });
  const problem = (from, severity, message) => ({ from, to: from + 2, severity, message });
  const { state: next } = state.update(
    setDiagnostics(state, [
      problem(14, "error", "bad four"),
      problem(0, "warning", "odd one\nHint: write it out"),
      problem(4, "error", "bad two\nHint: no"),
      problem(5, "error", "worse two"),
    ]),
  );
  assert.deepEqual(lineProblems(next), [
    { at: 7, severity: "error", text: "bad two", more: 2 },
    { at: 18, severity: "error", text: "bad four", more: 0 },
  ]);
  assert.deepEqual(lineProblems(state), []);
});
