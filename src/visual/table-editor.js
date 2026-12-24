// A table as a grid of cells to type in. Each cell is a small editor of its
// own, showing its text the way the main one does; what's typed goes straight
// to the document's source, which is where undo and everything else happens.
import { redo, undo } from "@codemirror/commands";
import { Annotation, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { EditorView, ViewPlugin, keymap, runScopeHandlers } from "@codemirror/view";
import { paragraphAt } from "./edits.js";
import { visualMode } from "./index.js";
import { mapNodes } from "./tree.js";
import { insideTable, planned, visualField, visualHost, visualSync } from "./state.js";
import * as model from "./table-model.js";
import { tables } from "./widgets.js";

const synced = Annotation.define();

/** Keeps the cells of a view's tables and their text in the source together. */
export const visualTables = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.grids = new Set();
      this.focus = null; // the cell to put the cursor in, once it's there
      this.held = []; // what was typed until then
      this.hold = (event) => {
        if (event.key === "Shift" || event.key === "Control" || event.key === "Meta") return;
        event.preventDefault();
        event.stopPropagation();
        this.held.push(event);
      };
    }
    destroy() {
      this.release();
    }
    /** Puts the cursor in cell `r`, `c` of the table at `at`, when it's drawn. */
    await(at, r, c) {
      this.release();
      this.focus = { at, r, c };
      window.addEventListener("keydown", this.hold, true);
      this.timer = setTimeout(() => this.release(), 1500);
    }
    release() {
      this.focus = null;
      clearTimeout(this.timer);
      window.removeEventListener("keydown", this.hold, true);
    }
    /** The new table is there: goes to its cell, and types what was held. */
    arrive(grid) {
      const { focus } = this;
      if (!focus || !grid.focusCell(focus.r, focus.c)) return;
      this.release();
      while (this.held.length && !this.focus) {
        const event = this.held.shift();
        const { view } = grid.active();
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
          view.dispatch(view.state.replaceSelection(event.key), { userEvent: "input.type" });
        } else {
          runScopeHandlers(view, event, "editor");
        }
      }
    }
    update(update) {
      this.typing = [...this.grids].find((grid) => grid.hasFocus())?.place() ?? null;
      if (!update.docChanged) return;
      for (const grid of this.grids) grid.map(update.changes, update.state.doc);
    }
  },
  {
    // The editor may have moved the table in the page, which takes the cursor
    // out of it.
    provide: () =>
      EditorView.updateListener.of(({ view }) => view.plugin(visualTables)?.typing?.()),
  },
);

tables.mount = (widget, view) => {
  const grid = new Grid(widget, view);
  grid.dom.grid = grid;
  grid.dom.unmount = () => grid.destroy();
  return grid.dom;
};

tables.update = (dom, widget) => {
  const { grid } = dom;
  if (!grid || grid.key !== widget.key) return false;
  grid.show(widget);
  return true;
};

const button = (title, path, run) => {
  const b = document.createElement("button");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;
  // The cell keeps the cursor.
  b.addEventListener("mousedown", (e) => {
    e.preventDefault();
    run();
  });
  return b;
};

class Grid {
  constructor(widget, main) {
    this.main = main;
    this.plugin = main.plugin(visualTables);
    this.plugin?.grids.add(this);
    this.key = widget.key;
    this.table = widget.table;
    this.at = widget.at;
    this.cells = [];
    this.dom = document.createElement("span");
    this.dom.className = `cm-v-table${widget.selected ? " is-selected" : ""}`;
    this.dom.dataset.unit = "table";
    this.dom.append(this.toolbar());

    const scroller = document.createElement("span");
    scroller.className = "cm-v-table-scroll";
    const element = document.createElement("table");
    widget.table.rows.forEach((row, r) => {
      const tr = element.insertRow();
      tr.className = `is-${row.kind}`;
      row.cells.forEach((cell, c) => {
        const td = tr.insertCell();
        const side = widget.table.align[c];
        if (side) td.style.textAlign = side;
        this.cells.push(this.cell(td, cell, r, c));
      });
    });
    scroller.append(element);
    this.dom.append(scroller);
    if (widget.label) {
      const tag = document.createElement("span");
      tag.className = "cm-v-tag";
      tag.textContent = widget.label;
      this.dom.append(tag);
    }
    // Beside the cells: the table as a whole.
    this.dom.addEventListener("mousedown", (e) => {
      if (e.target.closest(".cm-editor, button")) return;
      e.preventDefault();
      this.select();
    });

    // Once the table is in the page.
    if (this.plugin?.focus?.at === this.unit()?.f) {
      queueMicrotask(() => this.plugin.arrive(this));
    }
  }

  destroy() {
    this.plugin?.grids.delete(this);
    for (const { view } of this.cells) view.destroy();
  }

  /** The whole of what the table is part of, such as its figure. */
  unit() {
    const { units } = this.main.state.field(visualField).layout;
    return units.find((u) => u.f <= this.table.f && this.table.t <= u.t) ?? null;
  }

  show(widget) {
    this.table = widget.table;
    this.dom.classList.toggle("is-selected", Boolean(widget.selected));
    let i = 0;
    for (const row of widget.table.rows) {
      for (const cell of row.cells) Object.assign(this.cells[i++], { f: cell.f, t: cell.t });
    }
    this.sync(this.main.state.doc);
    for (const cell of this.cells) cell.view.plugin(visualSync)?.later();
  }

  map(changes, doc) {
    const [node] = mapNodes([this.table.node], changes);
    for (const cell of this.cells) {
      cell.f = changes.mapPos(cell.f, -1);
      cell.t = changes.mapPos(cell.t, 1);
    }
    // Until the source is read again: what's typed in cells doesn't change it.
    this.table = (node && model.simpleTable(node, doc)) ?? this.table;
    this.sync(doc);
  }

  /** Brings the cells up to date with the source, after undo for example. */
  sync(doc) {
    for (const { view, f, t, held } of this.cells) {
      if (held) continue;
      const text = doc.sliceString(f, t);
      const old = view.state.doc.toString();
      if (text === old) continue;
      let a = 0;
      while (a < text.length && a < old.length && text[a] === old[a]) a++;
      let b = 0;
      while (b < text.length - a && b < old.length - a && text.at(-1 - b) === old.at(-1 - b)) b++;
      view.dispatch({
        changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) },
        annotations: [synced.of(true), planned.of(true)],
      });
    }
  }

  cell(parent, { f, t }, r, c) {
    const { main } = this;
    const entry = { f, t, r, c, view: null, held: null };
    const host = main.state.facet(visualHost);
    const shifted = (items) =>
      items.map((w) => ({ ...w, from: w.from + entry.f, to: w.to + entry.f }));
    entry.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: main.state.doc.sliceString(f, t),
        extensions: [
          insideTable.of(true),
          Prec.highest(keymap.of(this.keys(r, c))),
          visualMode({
            ...host,
            cellExtensions: null,
            fragments: (_state, items) => host.fragments(main.state, shifted(items)),
          }),
          host.cellExtensions ?? [],
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (update.focusChanged) this.dom.classList.toggle("is-editing", this.hasFocus());
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(synced))) {
              this.write(entry, entry.held ? entry.held.compose(update.changes) : update.changes);
            } else if (update.selectionSet || update.focusChanged) {
              host.onCell?.(entry.view);
            }
          }),
        ],
      }),
    });
    return entry;
  }

  /** Puts what was typed in a cell in the source. */
  write(entry, changes) {
    const { main } = this;
    // Text from an input method goes there once it's done: moving the table
    // meanwhile would end that.
    if (entry.view.compositionStarted) {
      if (!entry.held) {
        const done = () => setTimeout(() => entry.held && this.write(entry, entry.held));
        entry.view.contentDOM.addEventListener("compositionend", done, { once: true });
      }
      entry.held = changes;
      return;
    }
    entry.held = null;
    const list = [];
    changes.iterChanges((from, to, _f, _t, insert) => {
      list.push({ from: from + entry.f, to: to + entry.f, insert });
    });
    main.dispatch({
      changes: list,
      annotations: planned.of(true),
      userEvent: "input.type",
    });
  }

  hasFocus() {
    return this.dom.contains(document.activeElement);
  }

  /** Remembers where someone is typing, to go back there. */
  place() {
    const { view } = this.active();
    const scroller = this.dom.querySelector(".cm-v-table-scroll");
    const { scrollLeft } = scroller;
    return () => {
      if (!view.dom.isConnected || view.hasFocus) return;
      view.focus();
      scroller.scrollLeft = scrollLeft;
    };
  }

  active() {
    return this.cells.find(({ view }) => view.hasFocus) ?? this.last ?? this.cells[0];
  }

  focusCell(r, c, end = true) {
    const cell = this.cells.find((o) => o.r === r && o.c === c);
    if (!cell) return false;
    this.last = cell;
    cell.view.focus();
    cell.view.dispatch({
      selection: EditorSelection.cursor(end ? cell.view.state.doc.length : 0),
      scrollIntoView: true,
    });
    return true;
  }

  select() {
    const unit = this.unit();
    if (!unit) return;
    this.main.focus();
    this.main.dispatch({
      selection: EditorSelection.range(unit.f, unit.t),
      annotations: planned.of(true),
      userEvent: "select.unit",
    });
  }

  leave(down) {
    const { main } = this;
    const unit = this.unit();
    main.focus();
    main.dispatch({
      selection: EditorSelection.range(unit.f, unit.t),
      annotations: planned.of(true),
    });
    const { doc } = main.state;
    if (down && !doc.sliceString(unit.t).trim()) main.dispatch(paragraphAt(main.state, unit.t));
  }

  /** Changes the table's source, and goes to a cell of the new one. */
  change(make, r, c) {
    const { main } = this;
    const changes = make(this.table, main.state.doc);
    if (!changes) return;
    const unit = this.unit();
    if (unit) this.plugin?.await(unit.f, r, c);
    main.dispatch({ changes, annotations: planned.of(true), userEvent: "input.table" });
  }

  keys(r, c) {
    const { rows } = this.table;
    const { columns } = this.table;
    const next = () =>
      this.focusCell(r, c + 1) ||
      this.focusCell(r + 1, 0) ||
      this.change((t, doc) => model.addRow(t, doc, r), r + 1, 0);
    const previous = () =>
      this.focusCell(r, c - 1) || this.focusCell(r - 1, columns - 1) || this.leave(false);
    const atEdge = (view, forward) => {
      const { main } = view.state.selection;
      if (!main.empty) return false;
      const moved = view.moveVertically(main, forward);
      return moved.head === main.head || moved.head === (forward ? view.state.doc.length : 0);
    };
    const run = (command) => () => {
      command(this.main);
      return true;
    };
    return [
      { key: "Tab", run: () => (next(), true), shift: () => (previous(), true) },
      {
        key: "Enter",
        run: () => {
          if (this.focusCell(r + 1, c)) return true;
          this.change((t, doc) => model.addRow(t, doc, r), r + 1, c);
          return true;
        },
      },
      { key: "Escape", run: () => (this.select(), true) },
      { key: "Mod-Enter", run: () => (this.leave(true), true) },
      {
        key: "ArrowDown",
        run: (view) =>
          atEdge(view, true) && (this.focusCell(r + 1, c, false) || (this.leave(true), true)),
      },
      {
        key: "ArrowUp",
        run: (view) =>
          atEdge(view, false) && (this.focusCell(r - 1, c) || (this.leave(false), true)),
      },
      {
        key: "ArrowRight",
        run: (view) =>
          view.state.selection.main.empty &&
          view.state.selection.main.head === view.state.doc.length &&
          (this.focusCell(r, c + 1, false) || this.focusCell(r + 1, 0, false) || rows.length > 0),
      },
      {
        key: "ArrowLeft",
        run: (view) =>
          view.state.selection.main.empty &&
          view.state.selection.main.head === 0 &&
          (this.focusCell(r, c - 1) || this.focusCell(r - 1, columns - 1) || rows.length > 0),
      },
      { key: "Mod-z", run: run(undo) },
      { key: "Mod-y", run: run(redo) },
      { key: "Mod-Shift-z", run: run(redo) },
    ];
  }

  toolbar() {
    const bar = document.createElement("span");
    bar.className = "cm-v-bar cm-v-table-bar";
    // What a button does, at the cell the cursor is in, and which to go to.
    const act =
      (make, to = (r, c) => [r, c]) =>
      () => {
        const { r, c } = this.active();
        this.change((table, doc) => make(table, doc, r, c), ...to(r, c));
      };
    const line = () => document.createElement("i");
    const align = (side, path) =>
      button(
        `Align the column ${side === "center" ? "to the centre" : side}`,
        path,
        act((t, d, r, c) => model.alignColumn(t, d, c, side)),
      );
    bar.append(
      button(
        "Add a row below",
        "M2.5 3h11v5h-11zM8 10.5v4M6 12.5h4",
        act(model.addRow, (r, c) => [r + 1, c]),
      ),
      button(
        "Add a column to the right",
        "M3 2.5h5v11H3zM10.5 8h4M12.5 6v4",
        act(
          (t, d, r, c) => model.addColumn(t, d, c),
          (r, c) => [r, c + 1],
        ),
      ),
      line(),
      button(
        "Remove the row",
        "M2.5 3h11v5h-11zM6 12.5h4",
        act(model.removeRow, (r, c) => [Math.max(0, r - 1), c]),
      ),
      button(
        "Remove the column",
        "M3 2.5h5v11H3zM10.5 8h4",
        act(
          (t, d, r, c) => model.removeColumn(t, d, c),
          (r, c) => [r, Math.max(0, c - 1)],
        ),
      ),
      line(),
      align("left", "M2.5 3.5h11M2.5 8h6M2.5 12.5h9"),
      align("center", "M2.5 3.5h11M5 8h6M3.5 12.5h9"),
      align("right", "M2.5 3.5h11M7.5 8h6M4.5 12.5h9"),
      line(),
      button("Header row", "M2.5 3h11v10h-11zM2.5 6.5h11M3 4.8h10", act(model.toggleHeader)),
      button("Select the table", "M3 3h10v10H3zM3 8h10M8 3v10", () => this.select()),
    );
    return bar;
  }
}
