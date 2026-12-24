// The visual editor's state: the document's structure and what the engine made
// of its parts, kept in place while the text changes, and the layout from them.
import { Annotation, Facet, StateEffect, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { SELECTION, layout } from "./layout.js";
import { mapNodes, tidy } from "./tree.js";
import { prepare } from "./widgets.js";

/**
 * What the visual editor asks of the app:
 *   structure(text)          the document's structure (the engine's `structure`)
 *   fragments(state, items)  what the engine made of ranges, or null when that
 *                            isn't known now (its `fragments`)
 *   open(target)             opens a link or an included file
 *   labels()                 names that can be referred to: [{ name, detail }]
 */
export const visualHost = Facet.define({ combine: (values) => values[0] ?? null });

export const setStructure = StateEffect.define();
export const setFragments = StateEffect.define();

/** Marks a change that already keeps the markup sound (see guard.js). */
export const planned = Annotation.define();

/** Whether the editor is a cell of a table, whose text ends with a `]`. */
export const insideTable = Facet.define({ combine: (values) => values.some(Boolean) });

const keyOf = (f, t) => `${f},${t}`;

/** Runs a layout, noting what it asked about the selection. */
function lay(value, state) {
  const { from, to } = state.selection.main;
  const fragment = (f, t) => value.fragments.get(keyOf(f, t))?.frag ?? null;
  value.layout = layout(state.doc, value.nodes, { from, to, typing: value.typing }, fragment);
  return value;
}

export const visualField = StateField.define({
  create(state) {
    const nothing = { nodes: [], ready: false, fresh: false, fragments: new Map(), typing: null };
    return lay(nothing, state);
  },
  update(value, tr) {
    let { nodes, fragments, fresh, ready } = value;
    let redo = false;
    if (tr.docChanged) {
      nodes = mapNodes(nodes, tr.changes);
      fragments = mapFragments(fragments, tr.changes);
      fresh = false;
    }
    for (const effect of tr.effects) {
      if (effect.is(setStructure)) {
        nodes = tidy(effect.value, tr.state.doc);
        fresh = ready = true;
        redo = true;
      } else if (effect.is(setFragments)) {
        fragments = new Map(fragments);
        for (const [f, t, frag, turn] of effect.value)
          fragments.set(keyOf(f, t), { f, t, frag, turn });
        redo = true;
      }
    }
    if (!redo && !tr.docChanged && !tr.selection) return value;
    const typing = typingAt(value, tr);
    const next = { nodes, fragments, fresh, ready, typing, layout: value.layout };
    if (!redo && tr.docChanged) next.layout = mapLayout(value.layout, tr.changes);
    if (redo || layoutChanges(next.layout, tr.state.selection.main, typing))
      return lay(next, tr.state);
    return next;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.layout.decorations),
    EditorView.atomicRanges.of((view) => atomicSet(view.state.field(field).layout)),
  ],
});

function mapFragments(fragments, changes) {
  const out = new Map();
  for (const entry of fragments.values()) {
    const f = changes.mapPos(entry.f, 1);
    const t = changes.mapPos(entry.t, -1);
    if (f < t) out.set(keyOf(f, t), { ...entry, f, t });
  }
  return out;
}

function mapLayout(old, changes) {
  const span = (o) => ({ ...o, f: changes.mapPos(o.f, 1), t: changes.mapPos(o.t, -1) });
  const pair = ([f, t]) => [changes.mapPos(f, 1), changes.mapPos(t, -1)];
  const wide = ([f, t]) => f < t;
  return {
    ...old,
    decorations: old.decorations.map(changes),
    atomic: old.atomic.map(pair).filter(wide),
    runs: old.runs
      .map((run) => {
        const { f, t } = span(run);
        const place = (pos) => Math.min(Math.max(changes.mapPos(pos, -1), f), t);
        return { f, t, stops: run.stops.map(place), breaks: run.breaks.map(place) };
      })
      .filter((run) => run.f < run.t),
    units: old.units.map(span).filter((u) => u.f < u.t),
    wants: old.wants.map(span).filter((w) => w.f < w.t),
    code: old.code.map(pair).filter(wide),
    asked: old.asked.map(({ f, t, ...rest }) => ({ ...span({ f, t }), ...rest })),
  };
}

/**
 * Where code is being typed: `#image` stays as it is while more of it may
 * come, until the cursor goes elsewhere.
 */
function typingAt(value, tr) {
  const { main } = tr.state.selection;
  if (!main.empty || tr.annotation(planned)) return null;
  if (tr.docChanged) return tr.isUserEvent("input") || tr.isUserEvent("delete") ? main.head : null;
  if (tr.selection) return null;
  return value.typing;
}

/** Whether a layout would come out differently with `sel` selected. */
function layoutChanges(old, { from, to }, typing) {
  const sel = { from, to, typing };
  return old.asked.some(({ f, t, how, was }) => SELECTION[how](sel, f, t) !== was);
}

const sets = new WeakMap();
function atomicSet(value) {
  let set = sets.get(value);
  if (!set) {
    set = value.atomicSet();
    sets.set(value, set);
  }
  return set;
}

// Counts compiles, to know which pictures may be old.
let turns = 1;

/** Asks the engine for the structure and the pictures, and puts them in. */
export const visualSync = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.host = view.state.facet(visualHost);
      this.asking = false;
      this.turn = ++turns;
      this.fetching = null;
      if (!view.state.field(visualField).fresh) this.ask();
      else this.later();
    }

    update(update) {
      if (update.docChanged) {
        if (this.fetching) this.fetching.changes = this.fetching.changes.compose(update.changes);
        this.ask();
      }
      if (
        update.viewportChanged ||
        update.startState.field(visualField).layout !== update.state.field(visualField).layout
      ) {
        this.later();
      }
    }

    destroy() {
      this.gone = true;
      clearTimeout(this.timer);
    }

    async ask() {
      if (this.asking) return;
      this.asking = true;
      try {
        for (;;) {
          const { doc } = this.view.state;
          const nodes = await this.host.structure(doc.toString());
          if (this.gone) return;
          if (this.view.state.doc !== doc) continue;
          this.view.dispatch({ effects: setStructure.of(nodes) });
          return;
        }
      } catch (e) {
        console.error("couldn't read the document's structure", e);
      } finally {
        this.asking = false;
      }
    }

    /** The document has been compiled: its pictures may have changed. */
    compiled() {
      this.turn = ++turns;
      this.fetch();
    }

    later() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.fetch(), 30);
    }

    /** Fetches pictures: what's on screen first, then the rest bit by bit. */
    async fetch() {
      if (this.fetching || this.gone) return;
      const { state, viewport } = this.view;
      const { layout, fragments, fresh } = state.field(visualField);
      if (!fresh) return; // asked again with the new structure
      const { turn } = this;
      const old = layout.wants.filter(({ f, t }) => fragments.get(keyOf(f, t))?.turn !== turn);
      const near = old.filter((w) => w.t >= viewport.from && w.f <= viewport.to);
      const items = (near.length ? near : old).slice(0, 150);
      if (!items.length) return;
      const fetching = { changes: state.changes([]) };
      this.fetching = fetching;
      let result = null;
      try {
        const known = (w) => fragments.get(keyOf(w.f, w.t))?.frag;
        result = await this.host.fragments(
          state,
          items.map((w) => ({
            from: w.f,
            to: w.t,
            inline: w.inline,
            text: Boolean(w.text),
            hash: known(w)?.hash ?? null,
          })),
        );
      } catch (e) {
        console.error("couldn't fetch what the document looks like", e);
      }
      this.fetching = null;
      if (this.gone || !result) return;
      const { changes } = fetching;
      const now = this.view.state.field(visualField).fragments;
      const found = [];
      let changed = false;
      items.forEach((w, i) => {
        const f = changes.mapPos(w.f, 1);
        const t = changes.mapPos(w.t, -1);
        if (f >= t) return;
        const got = result.items[i];
        const had = now.get(keyOf(f, t))?.frag ?? null;
        const same = got?.hash === had?.hash && (!had || had.base === result.size);
        // A picture that's as before isn't sent again.
        const frag = same ? had : got && prepare({ ...got, svg: got.svg ?? had?.svg }, result.size);
        changed ||= !same;
        found.push([f, t, frag, turn]);
      });
      if (changed) {
        this.view.dispatch({ effects: setFragments.of(found) });
      } else {
        // Nothing to show differently: only note that they're up to date.
        for (const [f, t, frag] of found) now.set(keyOf(f, t), { f, t, frag, turn });
      }
      this.later();
    }
  },
);

/** Tells the visual editor that the document has been compiled. */
export function refreshVisual(view) {
  view.plugin(visualSync)?.compiled();
}
