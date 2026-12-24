// The visual editor's state: the document's structure and what the engine made
// of its parts, kept in place while the text changes, and the layout from them.
import { Annotation, Facet, StateEffect, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { Run, SELECTION, atomicSet, layout } from "./layout.js";
import { mapNodes, movement, updated } from "./tree.js";
import { prepare } from "./widgets.js";

/**
 * What the visual editor asks of the app:
 *   structure(text, since, touched)
 *                            the document's structure, or how it changed since
 *                            an earlier one by edits in a range (the engine's
 *                            `structure`)
 *   fragments(state, items)  what the engine made of ranges, or null when that
 *                            isn't known now (its `fragments`)
 *   open(target)             opens a link or an included file
 *   labels()                 names that can be referred to: [{ name, detail }]
 */
export const visualHost = Facet.define({ combine: (values) => values[0] ?? null });

/** What lays the document out: `layout`, or the page editor's. */
export const layoutMaker = Facet.define({ combine: (values) => values[0] ?? layout });

/** The document's structure, as `updated` in tree.js returns it. */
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
  value.plain = true;
  const make = state.facet(layoutMaker);
  value.layout = make(state.doc, value.nodes, { from, to, typing: value.typing }, fragment);
  return value;
}

export const visualField = StateField.define({
  create(state) {
    const nothing = { nodes: [], ready: false, fresh: false, fragments: new Map(), typing: null };
    return lay(nothing, state);
  },
  update(value, tr) {
    let { nodes, fragments, fresh, ready } = value;
    // From the visual editor to the page editor, say.
    let redo = tr.startState.facet(layoutMaker) !== tr.state.facet(layoutMaker);
    let plain = value.plain;
    if (tr.docChanged) {
      plain &&= isPlain(value.layout, tr.changes, tr.startState.doc);
      nodes = mapNodes(nodes, tr.changes);
      fragments = mapFragments(fragments, tr.changes);
      fresh = false;
    }
    for (const effect of tr.effects) {
      if (effect.is(setStructure)) {
        nodes = effect.value.nodes;
        // Typing in the middle of a paragraph leaves the layout as it is.
        redo ||= !ready || !plain || !effect.value.same;
        fresh = ready = true;
      } else if (effect.is(setFragments)) {
        fragments = new Map(fragments);
        for (const [f, t, frag, turn] of effect.value)
          fragments.set(keyOf(f, t), { f, t, frag, turn });
        redo = true;
      }
    }
    if (!redo && !tr.docChanged && !tr.selection && fresh === value.fresh) return value;
    const typing = typingAt(value, tr);
    const next = { nodes, fragments, fresh, ready, typing, plain, layout: value.layout };
    if (!redo && tr.docChanged) next.layout = mapLayout(value.layout, tr.changes);
    if (redo || layoutChanges(next.layout, tr.state.selection.main, typing))
      return lay(next, tr.state);
    return next;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.layout.decorations),
    EditorView.atomicRanges.of((view) => setOf(view.state.field(field).layout)),
  ],
});

/**
 * Whether `changes` only change words, away from everything that is hidden,
 * drawn or shown as code. The layout then only moves, if the structure does.
 */
function isPlain(layout, changes, doc) {
  let plain = true;
  changes.iterChanges((f, t, _f, _t, inserted) => {
    const line = doc.lineAt(f);
    if (inserted.lines > 1 || line.to < t) plain = false;
    // Spaces at the start of a line are hidden.
    if (!line.text.slice(0, f - line.from).trim()) plain = false;
    // What's hidden between paragraphs moves along with the end of one.
    const isNext = (from) => f === t && from === t && t === line.to;
    const check = (from, to) => {
      if (from <= t && f <= to && !isNext(from)) plain = false;
    };
    for (const u of layout.units) check(u.f, u.t);
    for (const [from, to] of layout.code) check(from, to);
    for (const run of layout.runs) check(run.f, run.t);
    layout.decorations.between(f, t, (from, to) => {
      if (from < to && ((from >= f && from <= t) || (to >= f && to <= t))) check(from, to);
    });
  });
  return plain;
}

function mapFragments(fragments, changes) {
  const { first } = movement(changes);
  const out = new Map();
  for (const [key, entry] of fragments) {
    if (entry.t < first) {
      out.set(key, entry);
      continue;
    }
    const f = changes.mapPos(entry.f, 1);
    const t = changes.mapPos(entry.t, -1);
    if (f < t) out.set(keyOf(f, t), { ...entry, f, t });
  }
  return out;
}

function mapLayout(old, changes) {
  const { first, last, by } = movement(changes);
  const start = (pos) => (pos < first ? pos : pos > last ? pos + by : changes.mapPos(pos, 1));
  const end = (pos) => (pos < first ? pos : pos > last ? pos + by : changes.mapPos(pos, -1));
  const span = (o) => (o.t < first ? o : { ...o, f: start(o.f), t: end(o.t) });
  const run = (r) => {
    if (r.t < first) return r;
    if (r.f > last) return r.moved(by);
    const { f, t } = span({ f: r.f, t: r.t });
    const place = (pos) => Math.min(Math.max(end(pos), f), t);
    return Run.at(f, t, r.stops.map(place), r.breaks.map(place));
  };
  const some = (o) => o.f < o.t;
  return new Moved(old, changes, {
    decorations: old.decorations.map(changes),
    runs: old.runs.map(run).filter(some),
    units: old.units.map(span).filter(some),
    wants: old.wants.map(span).filter(some),
    code: old.code.map(([f, t]) => [start(f), end(t)]).filter(([f, t]) => f < t),
    asked: old.asked.map(span),
  });
}

/**
 * A layout that has moved along with changes. Its atomic ranges, which are many
 * and only for the arrow keys, are first moved when those ask for them.
 */
class Moved {
  #atomic;
  #changes;

  constructor(old, changes, parts) {
    Object.assign(this, parts);
    if (old instanceof Moved && old.#changes) {
      this.#atomic = old.#atomic;
      this.#changes = old.#changes.composeDesc(changes.desc);
    } else {
      this.#atomic = old.atomic;
      this.#changes = changes.desc;
    }
  }

  get atomic() {
    if (this.#changes) {
      const { first, last, by } = movement(this.#changes);
      const move = (pos, assoc) =>
        pos < first ? pos : pos > last ? pos + by : this.#changes.mapPos(pos, assoc);
      this.#atomic = this.#atomic
        .map((o) => (o[1] < first ? o : [move(o[0], 1), move(o[1], -1)]))
        .filter(([f, t]) => f < t);
      this.#changes = null;
    }
    return this.#atomic;
  }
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
function setOf(laid) {
  let set = sets.get(laid);
  if (!set) sets.set(laid, (set = atomicSet(laid.atomic)));
  return set;
}

/** The range that `changes` edited, with the one edited before them. */
export function touchedBy(changes, before) {
  let [f, t] = before
    ? [changes.mapPos(before[0], -1), changes.mapPos(before[1], 1)]
    : [Infinity, 0];
  changes.iterChangedRanges((_f, _t, from, to) => {
    f = Math.min(f, from);
    t = Math.max(t, to);
  });
  return [f, t];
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
      this.since = null; // which of the engine's structures the editor has
      this.touched = null; // where the text has been edited since
      this.turn = ++turns;
      this.fetching = null;
      if (!view.state.field(visualField).fresh) this.ask();
      else this.later();
    }

    update(update) {
      if (update.docChanged) {
        this.touched = touchedBy(update.changes, this.touched);
        if (this.fetching) this.fetching.changes = this.fetching.changes.compose(update.changes);
        this.ask();
      }
      if (
        update.viewportChanged ||
        update.startState.field(visualField).layout !== update.state.field(visualField).layout ||
        update.startState.field(visualField).fresh !== update.state.field(visualField).fresh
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
          const update = await this.host.structure(doc.toString(), this.since, this.touched);
          if (this.gone) return;
          const { state } = this.view;
          if (state.doc !== doc) continue;
          const now = updated(state.field(visualField).nodes, update, doc);
          this.since = now ? update.id : null;
          if (now) this.touched = null;
          if (!now) continue;
          this.view.dispatch({ effects: setStructure.of(now) });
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
