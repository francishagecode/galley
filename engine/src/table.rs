//! Changing the rows and columns of a table that's written out in the source.
//!
//! This goes by the syntax: the cells are the arguments without a name, laid out by
//! how many `columns` there are. A header or a footer has rows of its own. Tables with
//! merged or computed cells are left alone, as what's where isn't known.

use std::ops::Range;

use serde::{Deserialize, Serialize};
use typst::syntax::{parse_code, LinkedNode, Side, Source, SyntaxKind};

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    RowAbove,
    RowBelow,
    ColumnLeft,
    ColumnRight,
    DeleteRow,
    DeleteColumn,
    MoveUp,
    MoveDown,
    MoveLeft,
    MoveRight,
}

/// How large a table is, and which of its cells the cursor is in (from 0).
#[derive(Serialize)]
pub struct Shape {
    rows: usize,
    columns: usize,
    row: usize,
    column: usize,
}

#[derive(Serialize)]
pub struct Changed {
    /// Replacements, in order (UTF-16).
    edits: Vec<Edit>,
    /// Where the cursor goes, in the text with them made.
    cursor: usize,
}

#[derive(Serialize)]
struct Edit {
    from: usize,
    to: usize,
    insert: String,
}

const NOT_WRITTEN: &str = "Some of this table's cells are computed, so its rows aren't known.";
const MERGED: &str = "This table has merged cells, which have to be changed by hand.";
const COLUMNS: &str = "How many columns this table has is computed.";
const SET: &str = "How many columns this table has is set elsewhere. Write it in the table first.";
const MIXED: &str = "A row of this table is partly in the parentheses and partly after them.";

/// An argument without a name, or an item of an array.
#[derive(Clone)]
struct Item {
    range: Range<usize>,
    /// It's a content block after the parentheses, with no comma before.
    trails: bool,
    /// Where the commas around it are; there can be comments in between.
    comma_before: Option<usize>,
    comma_after: Option<usize>,
}

struct Row {
    cells: Vec<Item>,
    group: usize,
}

/// A header or a footer, as an argument of the table.
struct Group {
    whole: Item,
    is_header: bool,
}

/// What `columns` says.
enum Columns {
    Missing,
    /// The number, by itself or in `(1fr,) * 3`.
    Number(Range<usize>),
    Each(Vec<Item>),
}

struct Table<'a> {
    text: &'a str,
    range: Range<usize>,
    /// After the opening parenthesis.
    start: usize,
    count: usize,
    columns: Columns,
    /// The arrays with something for each column, such as `align`.
    by_column: Vec<Vec<Item>>,
    /// The one with the height of each row.
    by_row: Option<Vec<Item>>,
    rows: Vec<Row>,
    /// The rows belong to these: a header, a footer, or `None` for what's between.
    groups: Vec<Option<Group>>,
    row: usize,
    column: usize,
}

type Splices = Vec<(Range<usize>, String)>;

#[derive(Deserialize)]
pub struct ShapeArgs {
    text: String,
    /// Where the cursor is (UTF-16).
    offset: u32,
}

#[derive(Deserialize)]
pub struct ChangeArgs {
    text: String,
    offset: u32,
    change: Change,
}

/// The table around the cursor, if there's one.
pub fn shape(args: ShapeArgs) -> Result<Option<Shape>, String> {
    let source = Source::detached(args.text);
    Ok(find(&source, args.offset)?.map(|table| Shape {
        rows: table.rows.len(),
        columns: table.count,
        row: table.row,
        column: table.column,
    }))
}

/// Changes the table around the cursor, at the cell that's there.
pub fn change(args: ChangeArgs) -> Result<Changed, String> {
    change_at(&Source::detached(args.text), args.offset, args.change)
}

fn change_at(source: &Source, offset: u32, change: Change) -> Result<Changed, String> {
    let table = find(source, offset)?.ok_or("The cursor isn't in a table.")?;
    let cursor = source
        .lines()
        .utf16_to_byte(offset as usize)
        .unwrap_or(table.range.start);
    let (mut splices, cursor) = table.change(change, cursor)?;
    splices.sort_by_key(|(range, _)| range.start);

    let lines = source.lines();
    let utf16 = |byte| lines.byte_to_utf16(byte).unwrap_or(0);
    // The cursor's place is known in the new text.
    let mut new = String::new();
    let mut at = table.range.start;
    for (range, insert) in &splices {
        new.push_str(&table.text[at..range.start]);
        new.push_str(insert);
        at = range.end;
    }
    new.push_str(&table.text[at..table.range.end]);
    if !parse_code(&new).errors_and_warnings().0.is_empty() {
        return Err("That doesn't work with how this table is written.".to_string());
    }
    let within = new.get(..cursor - table.range.start).unwrap_or("");
    Ok(Changed {
        cursor: utf16(table.range.start) + within.encode_utf16().count(),
        edits: splices
            .into_iter()
            .map(|(range, insert)| Edit {
                from: utf16(range.start),
                to: utf16(range.end),
                insert,
            })
            .collect(),
    })
}

fn find(source: &Source, offset: u32) -> Result<Option<Table<'_>>, String> {
    let Some(cursor) = source.lines().utf16_to_byte(offset as usize) else {
        return Ok(None);
    };
    let root = LinkedNode::new(source.root());
    // At the end of a cell or the start of one, whichever side has a table.
    for side in [Side::Before, Side::After] {
        let mut node = root.leaf_at(cursor, side);
        while let Some(here) = node {
            if here.kind() == SyntaxKind::FuncCall {
                if let Some(args) = table_arguments(&here) {
                    let table = read(source.text(), &here, &args, cursor)?;
                    if matches!(table.columns, Columns::Missing) && sets_columns(&root) {
                        return Err(SET.to_string());
                    }
                    return Ok(Some(table));
                }
            }
            node = here.parent().cloned();
        }
    }
    Ok(None)
}

fn text_of(node: &LinkedNode) -> String {
    node.get().full_text().to_string()
}

/// Whether a set rule in here says how many columns tables have.
fn sets_columns(node: &LinkedNode) -> bool {
    if node.kind() == SyntaxKind::SetRule {
        let mut parts = node.children();
        let is_table = parts.any(|it| matches!(text_of(&it).as_str(), "table" | "grid"));
        let mut args = parts.filter(|it| it.kind() == SyntaxKind::Args);
        return is_table && args.any(|it| has_named(&it, &["columns"]));
    }
    node.children().any(|it| sets_columns(&it))
}

fn has_named(args: &LinkedNode, names: &[&str]) -> bool {
    args.children()
        .filter_map(|it| named(&it))
        .any(|(name, _)| names.contains(&name.as_str()))
}

/// The arguments of a call that makes a table: `table`, `grid` or one's own with `columns`.
fn table_arguments<'a>(call: &LinkedNode<'a>) -> Option<LinkedNode<'a>> {
    let callee = call.children().next()?;
    let args = call.children().find(|it| it.kind() == SyntaxKind::Args)?;
    let is_table = match text_of(&callee).as_str() {
        "table" | "grid" | "std.table" | "std.grid" => true,
        "page" | "std.page" => false,
        // What takes labels too, as `subpar.grid` does, has them beside the cells.
        _ => {
            has_named(&args, &["columns"])
                && !args.children().any(|it| it.kind() == SyntaxKind::Label)
        }
    };
    is_table.then_some(args)
}

fn named<'a>(node: &LinkedNode<'a>) -> Option<(String, LinkedNode<'a>)> {
    if node.kind() != SyntaxKind::Named {
        return None;
    }
    let name = node.children().next()?;
    let value = node.children().rfind(|it| !it.kind().is_trivia())?;
    Some((text_of(&name), value))
}

/// Which part of a table a call makes: `header` for `table.header`, or for `header` where
/// that's imported.
fn part_of(node: &LinkedNode) -> Option<String> {
    let callee = node
        .children()
        .next()
        .filter(|_| node.kind() == SyntaxKind::FuncCall)?;
    let name = text_of(&callee);
    let (table, part) = name.rsplit_once('.').unwrap_or(("table", &name));
    let is_known = matches!(part, "cell" | "header" | "footer" | "hline" | "vline");
    let is_table = matches!(table, "table" | "grid" | "std.table" | "std.grid");
    (is_known && is_table).then(|| part.to_string())
}

/// The arguments without a name; `None` if there's a spread one.
fn positional<'a>(args: &LinkedNode<'a>) -> Option<Vec<(LinkedNode<'a>, Item)>> {
    // Without parentheses, they all come after the name: `table[a]`.
    let mut trails = !args.children().any(|it| it.kind() == SyntaxKind::LeftParen);
    let mut found: Vec<(LinkedNode, Item)> = vec![];
    let mut comma = None;
    let mut is_last = false; // whether the last argument was one without a name
    for child in args.children() {
        match child.kind() {
            SyntaxKind::RightParen => trails = true,
            SyntaxKind::Spread => return None,
            SyntaxKind::Comma => {
                comma = Some(child.offset());
                if let Some((_, item)) = found.last_mut().filter(|_| is_last) {
                    item.comma_after = comma;
                }
            }
            SyntaxKind::Named => is_last = false,
            SyntaxKind::LeftParen | SyntaxKind::Error => {}
            kind if kind.is_trivia() => {}
            _ => {
                let item = Item {
                    range: child.range(),
                    trails,
                    comma_before: comma.filter(|_| !trails),
                    comma_after: None,
                };
                found.push((child, item));
                is_last = true;
            }
        }
    }
    Some(found)
}

fn items(found: Vec<(LinkedNode, Item)>) -> Vec<Item> {
    found.into_iter().map(|(_, item)| item).collect()
}

/// What's in an array that's written out.
fn array(node: &LinkedNode) -> Option<Vec<Item>> {
    (node.kind() == SyntaxKind::Array).then(|| positional(node).map(items))?
}

fn read_columns(value: &LinkedNode) -> Result<(Columns, usize), String> {
    let number = |node: &LinkedNode| -> Option<(Columns, usize)> {
        let count = text_of(node).parse().ok().filter(|count| *count > 0)?;
        (node.kind() == SyntaxKind::Int).then(|| (Columns::Number(node.range()), count))
    };
    let found = match value.kind() {
        SyntaxKind::Int => number(value),
        SyntaxKind::Auto => Some((Columns::Missing, 1)),
        SyntaxKind::Array => array(value)
            .filter(|each| !each.is_empty())
            .map(|each| (each.len(), Columns::Each(each)))
            .map(|(count, columns)| (columns, count)),
        SyntaxKind::Binary => {
            let parts: Vec<_> = value
                .children()
                .filter(|it| !it.kind().is_trivia())
                .collect();
            match parts.as_slice() {
                [each, by, times] if by.kind() == SyntaxKind::Star => {
                    let single = array(each).is_some_and(|each| each.len() == 1);
                    single.then(|| number(times)).flatten()
                }
                _ => None,
            }
        }
        // One width is one column.
        SyntaxKind::Numeric => Some((Columns::Missing, 1)),
        _ => None,
    };
    found.ok_or_else(|| COLUMNS.to_string())
}

fn read<'a>(
    text: &'a str,
    call: &LinkedNode,
    args: &LinkedNode,
    cursor: usize,
) -> Result<Table<'a>, String> {
    let mut columns = (Columns::Missing, 1);
    let mut arrays = vec![];
    let mut heights = None;
    for (name, value) in args.children().filter_map(|it| named(&it)) {
        match name.as_str() {
            "columns" => columns = read_columns(&value)?,
            "align" | "fill" | "stroke" | "inset" => arrays.extend(array(&value)),
            "rows" => heights = array(&value),
            _ => {}
        }
    }
    let (columns, count) = columns;

    // Cells in the order they're in, with those of a header or a footer apart.
    let mut groups: Vec<Option<Group>> = vec![];
    let mut rows: Vec<Row> = vec![];
    let mut add = |group: usize, (node, item): (LinkedNode, Item)| -> Result<(), String> {
        // Whatever it's called here: `cell`, or a function of one's own.
        if node.kind() == SyntaxKind::FuncCall {
            let mut args = node.children().filter(|it| it.kind() == SyntaxKind::Args);
            if args.any(|args| has_named(&args, &["colspan", "rowspan", "x", "y"])) {
                return Err(MERGED.to_string());
            }
        }
        let is_full = |row: &Row| row.group != group || row.cells.len() == count;
        let before = rows.last().filter(|row| !is_full(row));
        if before.is_some_and(|row| row.cells[0].trails != item.trails) {
            return Err(MIXED.to_string());
        }
        if rows.last().is_none_or(is_full) {
            rows.push(Row {
                cells: vec![],
                group,
            });
        }
        rows.last_mut().unwrap().cells.push(item);
        Ok(())
    };
    let mut in_body = false;
    for cell in positional(args).ok_or(NOT_WRITTEN)? {
        let part = part_of(&cell.0);
        match part.as_deref() {
            Some("hline" | "vline") => {}
            Some("header" | "footer") => {
                in_body = false;
                groups.push(Some(Group {
                    whole: cell.1,
                    is_header: part.as_deref() == Some("header"),
                }));
                let inner = cell.0.children().find(|it| it.kind() == SyntaxKind::Args);
                for cell in inner
                    .map_or(Some(vec![]), |args| positional(&args))
                    .ok_or(NOT_WRITTEN)?
                {
                    if !matches!(part_of(&cell.0).as_deref(), Some("hline" | "vline")) {
                        add(groups.len() - 1, cell)?;
                    }
                }
            }
            _ => {
                if !in_body {
                    groups.push(None);
                }
                in_body = true;
                add(groups.len() - 1, cell)?;
            }
        }
    }
    if rows.is_empty() {
        return Err("This table has no cells yet.".to_string());
    }

    // The cell the cursor is in, or else the last one before it.
    let (mut row, mut column) = (0, 0);
    for (r, cells) in rows.iter().enumerate() {
        for (c, cell) in cells.cells.iter().enumerate() {
            if cell.range.start <= cursor {
                (row, column) = (r, c);
            }
        }
    }
    let start = args
        .children()
        .find(|it| it.kind() == SyntaxKind::LeftParen)
        .map_or(args.range().start, |it| it.range().end);
    Ok(Table {
        text,
        range: call.range(),
        start,
        count,
        columns,
        by_column: arrays
            .into_iter()
            .filter(|each| each.len() == count)
            .collect(),
        by_row: heights.filter(|each| each.len() == rows.len()),
        rows,
        groups,
        row,
        column,
    })
}

impl Table<'_> {
    /// The space before `at`.
    fn space_before(&self, at: usize) -> &str {
        let before = &self.text[..at];
        &before[before.trim_end().len()..]
    }

    /// What goes between `item` and one before it that's written as they are here.
    fn gap(&self, item: &Item) -> String {
        if item.trails {
            return String::new();
        }
        let space = self.space_before(item.range.start);
        format!(",{}", if space.is_empty() { " " } else { space })
    }

    /// What goes between the cells of `row`.
    fn cell_gap(&self, row: &Row) -> String {
        match row.cells.get(1) {
            Some(second) => self.gap(second),
            None if row.cells[0].trails => String::new(),
            None => ", ".to_string(),
        }
    }

    fn row_range(&self, row: &Row) -> Range<usize> {
        row.cells[0].range.start..row.cells[row.cells.len() - 1].range.end
    }

    /// The comment after an item, on the rest of its line, without the comma between.
    fn note(&self, item: &Item) -> Option<Range<usize>> {
        let start = item.comma_after.map_or(item.range.end, |comma| comma + 1);
        let rest = &self.text[start..self.range.end];
        let line = rest[..rest.find('\n').filter(|_| !item.trails)?].trim_end();
        let said = line.trim_start();
        let is_note = said.starts_with("//")
            || (said.starts_with("/*") && said.find("*/")? == said.len() - 2);
        is_note.then(|| start..start + line.len())
    }

    /// What to take out so that the items from `first` to `last` are gone, with a comma
    /// and the space that go when they do. Comments between others stay.
    fn cut(&self, first: &Item, last: &Item) -> Range<usize> {
        let range = first.range.start..last.range.end;
        let space = self.space_before(range.start);
        let (before, after) = (first.comma_before, last.comma_after);
        let start = range.start - space.len();
        if space.contains('\n') {
            // A comment beside what goes is about that.
            if let Some(note) = self.note(last) {
                return start..note.end;
            }
            if before.is_some_and(|comma| comma + 1 < start) && after.is_none() {
                let rest = self.text[range.end..].trim_start_matches([' ', '\t']);
                let ends_line = rest.starts_with(['\n', '\r']);
                return if ends_line { start } else { range.start }..range.end;
            }
        }
        match (before, after) {
            (Some(before), _) if !space.contains('\n') => before..range.end,
            (Some(before), None) => before..range.end,
            (_, Some(after)) => {
                let rest = &self.text[after + 1..];
                let next = rest.trim_start();
                let space_after = &rest[..rest.len() - next.len()];
                if next.starts_with(')') && space_after.contains('\n') {
                    return range.start - space.len()..after + 1;
                }
                range.start..after + 1 + space_after.len()
            }
            (None, None) => range,
        }
    }

    /// Puts `new` among `items` as number `at`.
    fn put(&self, items: &[Item], at: usize, new: &str, gap: &str, splices: &mut Splices) {
        if let Some(item) = items.get(at) {
            splices.push((item.range.start..item.range.start, format!("{new}{gap}")));
        } else if let Some(last) = items.last() {
            splices.push((last.range.end..last.range.end, format!("{gap}{new}")));
        }
    }

    /// Puts another item like the one beside it in an array.
    fn put_like(&self, items: &[Item], at: usize, new: Option<&str>, splices: &mut Splices) {
        let beside = &items[at.saturating_sub(1).min(items.len() - 1)];
        let new = new.unwrap_or(&self.text[beside.range.clone()]);
        let gap = items
            .get(1)
            .map_or(", ".to_string(), |second| self.gap(second));
        self.put(items, at, new, &gap, splices);
    }

    /// Takes an item out of an array, which stays one.
    fn take(&self, items: &[Item], at: usize, splices: &mut Splices) {
        let mut range = self.cut(&items[at], &items[at]);
        // `(1fr)` is no array, but `(1fr,)` is.
        if items.len() == 2 && items[1].comma_after.is_none() {
            let end = items[1].range.end;
            match items[1].comma_before.filter(|_| at == 1) {
                Some(comma) => range.start = range.start.max(comma + 1),
                None => splices.push((end..end, ",".to_string())),
            }
        }
        splices.push((range, String::new()));
    }

    fn swap(&self, a: Range<usize>, b: Range<usize>, splices: &mut Splices) {
        let (first, second) = (
            self.text[a.clone()].to_string(),
            self.text[b.clone()].to_string(),
        );
        splices.push((a, second));
        splices.push((b, first));
    }

    /// The place in a cell to write at, where it is before `splices`, and after them.
    fn inside(&self, cell: &Item, splices: &Splices) -> usize {
        let text = &self.text[cell.range.clone()];
        let at = cell.range.start + usize::from(text.starts_with(['[', '"', '$']));
        moved(at, splices)
    }

    fn change(&self, change: Change, cursor: usize) -> Result<(Splices, usize), String> {
        let mut splices: Splices = vec![];
        let row = &self.rows[self.row];
        let cursor = match change {
            Change::RowAbove | Change::RowBelow => {
                let next = self.rows.get(self.row + 1);
                let is_last = next.is_none_or(|it| it.group != row.group);
                let header = self.groups[row.group]
                    .as_ref()
                    .filter(|it| is_last && it.is_header && change == Change::RowBelow);
                // What comes below a header isn't written after its name.
                let gap = match (header, next) {
                    (Some(_), Some(next)) if !next.cells[0].trails => self.cell_gap(next),
                    (Some(_), _) => ", ".to_string(),
                    _ => self.cell_gap(row),
                };
                let new = vec!["[]"; self.count].join(&gap);
                let first = &row.cells[0];
                // Where the cursor's column begins in what's new.
                let into = self.column * (gap.len() + 2) + 1;
                if change == Change::RowAbove {
                    let text = format!("{new}{}", self.gap(first));
                    splices.push((first.range.start..first.range.start, text));
                    if let Some(heights) = &self.by_row {
                        self.put_like(heights, self.row, Some("auto"), &mut splices);
                    }
                    moved(first.range.start, &before(&splices, first.range.start)) + into
                } else {
                    // Below a header is where the rest of the table starts.
                    let (at, gap_before) = match header {
                        Some(header) => (header.whole.range.end, self.gap(&header.whole)),
                        None => (self.row_range(row).end, self.gap(first)),
                    };
                    let missing = if header.is_some() {
                        0
                    } else {
                        self.count - row.cells.len()
                    };
                    let filled = format!("{gap}[]").repeat(missing);
                    let last = header.map_or(&row.cells[row.cells.len() - 1], |it| &it.whole);
                    let note = self.note(last).filter(|_| gap_before.contains('\n'));
                    let (at, ahead) = match note.filter(|_| missing == 0) {
                        // A comment beside the row above stays there.
                        Some(note) => {
                            let space = &gap_before[1..];
                            let has_comma = last.comma_after.is_some();
                            if !has_comma {
                                splices.push((at..at, ",".to_string()));
                            }
                            let comma = if has_comma { "," } else { "" };
                            splices.push((note.end..note.end, format!("{space}{new}{comma}")));
                            (note.end, space.len())
                        }
                        None => {
                            splices.push((at..at, format!("{filled}{gap_before}{new}")));
                            (at, filled.len() + gap_before.len())
                        }
                    };
                    if let Some(heights) = &self.by_row {
                        self.put_like(heights, self.row + 1, Some("auto"), &mut splices);
                    }
                    moved(at, &before(&splices, at)) + ahead + into
                }
            }
            Change::ColumnLeft | Change::ColumnRight => {
                let at = self.column + usize::from(change == Change::ColumnRight);
                match &self.columns {
                    Columns::Missing if row.cells[0].trails => {
                        return Err(
                            "Write how many columns it has first: table(columns: 2).".into()
                        );
                    }
                    Columns::Missing if self.rows.is_empty() => unreachable!(),
                    Columns::Missing => {
                        if self.text[self.range.clone()].contains("columns:") {
                            return Err(COLUMNS.to_string());
                        }
                        let rest = &self.text[self.start..];
                        let space = &rest[..rest.len() - rest.trim_start().len()];
                        let space = if space.is_empty() { " " } else { space };
                        let text = format!("columns: 2,{space}");
                        let start = self.start + rest.len() - rest.trim_start().len();
                        splices.push((start..start, text));
                    }
                    Columns::Number(range) => {
                        splices.push((range.clone(), (self.count + 1).to_string()));
                    }
                    Columns::Each(each) => self.put_like(each, at, Some("auto"), &mut splices),
                }
                for each in &self.by_column {
                    self.put_like(each, at, None, &mut splices);
                }
                for row in &self.rows {
                    if at < row.cells.len() || row.cells.len() == self.count {
                        self.put(&row.cells, at, "[]", &self.cell_gap(row), &mut splices);
                    }
                }
                match row.cells.get(at) {
                    Some(cell) => moved(cell.range.start, &before(&splices, cell.range.start)) + 1,
                    // The last row isn't finished, and gets nothing.
                    None if row.cells.len() < self.count => {
                        self.inside(&row.cells[self.column], &splices)
                    }
                    None => {
                        let end = row.cells[row.cells.len() - 1].range.end;
                        moved(end, &before(&splices, end)) + self.cell_gap(row).len() + 1
                    }
                }
            }
            Change::DeleteRow => {
                if self.rows.len() == 1 {
                    return Err("That's the only row of the table.".to_string());
                }
                let is_alone = self.rows.iter().filter(|it| it.group == row.group).count() == 1;
                let range = match &self.groups[row.group] {
                    Some(it) if is_alone => self.cut(&it.whole, &it.whole),
                    _ => self.cut(&row.cells[0], &row.cells[row.cells.len() - 1]),
                };
                splices.push((range, String::new()));
                if let Some(heights) = &self.by_row {
                    self.take(heights, self.row, &mut splices);
                }
                let beside = self
                    .rows
                    .get(self.row + 1)
                    .unwrap_or(&self.rows[self.row.max(1) - 1]);
                let cell = beside.cells.get(self.column).unwrap_or(&beside.cells[0]);
                self.inside(cell, &splices)
            }
            Change::DeleteColumn => {
                if self.count == 1 {
                    return Err("That's the only column of the table.".to_string());
                }
                match &self.columns {
                    Columns::Number(range) => {
                        splices.push((range.clone(), (self.count - 1).to_string()));
                    }
                    Columns::Each(each) => self.take(each, self.column, &mut splices),
                    Columns::Missing => {}
                }
                for each in &self.by_column {
                    self.take(each, self.column, &mut splices);
                }
                for row in &self.rows {
                    if let Some(cell) = row.cells.get(self.column) {
                        splices.push((self.cut(cell, cell), String::new()));
                    }
                }
                let beside = row
                    .cells
                    .get(self.column + 1)
                    .or(row.cells.get(self.column.max(1) - 1));
                self.inside(beside.unwrap_or(&row.cells[0]), &splices)
            }
            Change::MoveUp | Change::MoveDown => {
                let other = match change {
                    Change::MoveUp => self.row.checked_sub(1),
                    _ => Some(self.row + 1).filter(|it| *it < self.rows.len()),
                };
                let other = other.filter(|it| self.rows[*it].group == row.group);
                let other = other.ok_or("There's no row to change places with.")?;
                let [a, b] = [self.row.min(other), self.row.max(other)];
                if self.rows[b].cells.len() < self.count {
                    return Err("The last row isn't finished.".to_string());
                }
                if let Some(heights) = &self.by_row {
                    self.swap(
                        heights[a].range.clone(),
                        heights[b].range.clone(),
                        &mut splices,
                    );
                }
                let [above, below] = [a, b].map(|it| self.row_range(&self.rows[it]));
                self.swap(above.clone(), below.clone(), &mut splices);
                // And the comments beside them, if both end their lines.
                let [one, two] = [a, b].map(|it| {
                    let last = &self.rows[it].cells[self.count - 1];
                    let start = last.comma_after.map_or(last.range.end, |comma| comma + 1);
                    let rest = self.text[start..].trim_start_matches([' ', '\t']);
                    let ends_line = rest.starts_with(['\n', '\r']);
                    self.note(last).or(ends_line.then_some(start..start))
                });
                let (one, two) = one.zip(two).unwrap_or((above.end..above.end, 0..0));
                let more = two.len() as isize - one.len() as isize;
                if !one.is_empty() || !two.is_empty() {
                    self.swap(one, two, &mut splices);
                }
                let after = swapped(cursor, &above, &below);
                if above.contains(&cursor) || cursor == above.end {
                    after.saturating_add_signed(more)
                } else {
                    after
                }
            }
            Change::MoveLeft | Change::MoveRight => {
                let other = match change {
                    Change::MoveLeft => self.column.checked_sub(1),
                    _ => Some(self.column + 1).filter(|it| *it < self.count),
                };
                let other = other.ok_or("There's no column to change places with.")?;
                let [a, b] = [self.column.min(other), self.column.max(other)];
                let mut arrays: Vec<&Vec<Item>> = self.by_column.iter().collect();
                if let Columns::Each(each) = &self.columns {
                    arrays.push(each);
                }
                arrays.extend(self.rows.iter().map(|row| &row.cells));
                if self.rows.iter().any(|row| row.cells.len() == b) {
                    return Err("The last row isn't finished.".to_string());
                }
                for items in arrays {
                    if let (Some(a), Some(b)) = (items.get(a), items.get(b)) {
                        self.swap(a.range.clone(), b.range.clone(), &mut splices);
                    }
                }
                match (row.cells.get(a), row.cells.get(b)) {
                    (Some(a), Some(b)) => swapped(cursor, &a.range, &b.range),
                    _ => cursor,
                }
            }
        };
        Ok((splices, cursor))
    }
}

/// Those of `splices` that are before `at`, and not right there.
fn before(splices: &Splices, at: usize) -> Splices {
    splices
        .iter()
        .filter(|(range, _)| range.end < at)
        .cloned()
        .collect()
}

/// Where `at` is once `splices` are made; it's in none of them.
fn moved(at: usize, splices: &Splices) -> usize {
    let done = splices.iter().filter(|(range, _)| range.end <= at);
    let (more, less) = done.fold((0, 0), |(more, less), (range, insert)| {
        (more + insert.len(), less + range.len())
    });
    at + more - less
}

/// Where `cursor` is once `a` and `b`, which comes after it, have changed places.
fn swapped(cursor: usize, a: &Range<usize>, b: &Range<usize>) -> usize {
    if a.contains(&cursor) || cursor == a.end {
        b.end - a.end + cursor
    } else if b.contains(&cursor) || cursor == b.end {
        cursor - (b.start - a.start)
    } else {
        cursor
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The text with a change made; `|` is the cursor in both.
    fn run(marked: &str, what: Change) -> String {
        let cursor = marked.find('|').unwrap();
        let text = marked.replacen('|', "", 1);
        let source = Source::detached(text.clone());
        let offset = source.lines().byte_to_utf16(cursor).unwrap() as u32;
        let changed = match change_at(&source, offset, what) {
            Ok(changed) => changed,
            Err(why) => return why,
        };
        let units: Vec<u16> = text.encode_utf16().collect();
        let mut new: Vec<u16> = vec![];
        let mut at = 0;
        for edit in &changed.edits {
            assert!(edit.from >= at, "edits overlap: {marked}");
            new.extend(&units[at..edit.from]);
            new.extend(edit.insert.encode_utf16());
            at = edit.to;
        }
        new.extend(&units[at..]);
        let after = Source::detached(String::from_utf16(&new).unwrap());
        assert!(
            after.root().errors_and_warnings().0.is_empty(),
            "broken: {}",
            after.text()
        );
        new.insert(changed.cursor, u16::from(b'|'));
        String::from_utf16(&new).unwrap()
    }

    const ROWS: &str = "#table(\n  columns: 2,\n  [a], [b|],\n  [ü], [𝒳],\n)";

    #[test]
    fn puts_in_rows() {
        assert_eq!(
            run(ROWS, Change::RowBelow),
            "#table(\n  columns: 2,\n  [a], [b],\n  [], [|],\n  [ü], [𝒳],\n)"
        );
        assert_eq!(
            run(ROWS, Change::RowAbove),
            "#table(\n  columns: 2,\n  [], [|],\n  [a], [b],\n  [ü], [𝒳],\n)"
        );
        assert_eq!(
            run("#table(columns: 2, [a], [b], [𝒳], [d|])", Change::RowBelow),
            "#table(columns: 2, [a], [b], [𝒳], [d], [], [|])"
        );
        // Cells on lines of their own, and a last row that isn't full.
        assert_eq!(
            run(
                "#grid(\n  columns: 2,\n  [a],\n  [b],\n  [c|]\n)",
                Change::RowBelow
            ),
            "#grid(\n  columns: 2,\n  [a],\n  [b],\n  [c], [],\n  [|], []\n)"
        );
        assert_eq!(
            run("#table(columns: 2)[a][b|]", Change::RowBelow),
            "#table(columns: 2)[a][b][][|]"
        );
        assert_eq!(
            run("#table(rows: (1cm, 2cm), [a|], [b])", Change::RowBelow),
            "#table(rows: (1cm, auto, 2cm), [a], [|], [b])"
        );
    }

    #[test]
    fn puts_in_columns() {
        assert_eq!(
            run(ROWS, Change::ColumnRight),
            "#table(\n  columns: 3,\n  [a], [b], [|],\n  [ü], [𝒳], [],\n)"
        );
        assert_eq!(
            run(ROWS, Change::ColumnLeft),
            "#table(\n  columns: 3,\n  [a], [|], [b],\n  [ü], [], [𝒳],\n)"
        );
        assert_eq!(
            run(
                "#table(columns: (auto, 1fr), align: (left, right), [a|], [b], [c])",
                Change::ColumnLeft
            ),
            "#table(columns: (auto, auto, 1fr), align: (left, left, right), [|], [a], [b], [], [c])"
        );
        assert_eq!(
            run(
                "#table(columns: (1fr,) * 2, align: center, [a], [b|])",
                Change::ColumnRight
            ),
            "#table(columns: (1fr,) * 3, align: center, [a], [b], [|])"
        );
        assert_eq!(
            run("#table([a|], [b])", Change::ColumnRight),
            "#table(columns: 2, [a], [|], [b], [])"
        );
    }

    #[test]
    fn knows_headers_and_lines() {
        let table =
            "#table(\n  columns: 2,\n  table.header([A], [B|]),\n  table.hline(),\n  [c], [d],\n)";
        assert_eq!(
            run(table, Change::RowBelow),
            "#table(\n  columns: 2,\n  table.header([A], [B]),\n  [], [|],\n  table.hline(),\n  [c], [d],\n)"
        );
        assert_eq!(
            run(table, Change::ColumnRight),
            "#table(\n  columns: 3,\n  table.header([A], [B], [|]),\n  table.hline(),\n  [c], [d], [],\n)"
        );
        assert_eq!(
            run(table, Change::DeleteRow),
            "#table(\n  columns: 2,\n  table.hline(),\n  [c], [|d],\n)"
        );
        assert_eq!(
            run(table, Change::MoveDown),
            "There's no row to change places with."
        );
    }

    #[test]
    fn takes_out_rows_and_columns() {
        assert_eq!(
            run(ROWS, Change::DeleteRow),
            "#table(\n  columns: 2,\n  [ü], [|𝒳],\n)"
        );
        assert_eq!(
            run(ROWS, Change::DeleteColumn),
            "#table(\n  columns: 1,\n  [|a],\n  [ü],\n)"
        );
        assert_eq!(
            run(
                "#table(\n  columns: 2,\n  [a], [b],\n  [c|], [d],\n)",
                Change::DeleteRow
            ),
            "#table(\n  columns: 2,\n  [|a], [b],\n)"
        );
        assert_eq!(
            run(
                "#table(\n  columns: 2,\n  [a|], [b],\n  [c], [d]\n)",
                Change::DeleteColumn
            ),
            "#table(\n  columns: 1,\n  [|b],\n  [d]\n)"
        );
        assert_eq!(
            run(
                "#table(columns: (auto, 1fr), [a|], [b], [c], [d])",
                Change::DeleteColumn
            ),
            "#table(columns: (1fr,), [|b], [d])"
        );
        assert_eq!(
            run(
                "#table(columns: (auto, 1fr,), align: (left, right), [a], [b|])",
                Change::DeleteColumn
            ),
            "#table(columns: (auto,), align: (left,), [|a])"
        );
        assert_eq!(
            run("#table(columns: 2)[a][b][c|][d]", Change::DeleteRow),
            "#table(columns: 2)[|a][b]"
        );
        assert_eq!(
            run("#table([a|])", Change::DeleteRow),
            "That's the only row of the table."
        );
        assert_eq!(
            run("#table([a|])", Change::DeleteColumn),
            "That's the only column of the table."
        );
    }

    #[test]
    fn moves_rows_and_columns() {
        assert_eq!(
            run(ROWS, Change::MoveDown),
            "#table(\n  columns: 2,\n  [ü], [𝒳],\n  [a], [b|],\n)"
        );
        assert_eq!(
            run(
                "#table(columns: (1cm, 2cm), [a], [𝒳|𝒳], [ccc], [d])",
                Change::MoveLeft
            ),
            "#table(columns: (2cm, 1cm), [𝒳|𝒳], [a], [d], [ccc])"
        );
        assert_eq!(
            run(ROWS, Change::MoveUp),
            "There's no row to change places with."
        );
        assert_eq!(
            run(ROWS, Change::MoveRight),
            "There's no column to change places with."
        );
        assert_eq!(
            run("#table(columns: 2, [a|], [b], [c])", Change::MoveDown),
            "The last row isn't finished."
        );
    }

    #[test]
    fn leaves_alone_what_it_cannot_tell() {
        assert_eq!(
            run("a| b", Change::RowBelow),
            "The cursor isn't in a table."
        );
        assert_eq!(run("#table(columns: n, [a|])", Change::RowBelow), COLUMNS);
        assert_eq!(
            run("#table(columns: 2, ..cells, [a|])", Change::RowBelow),
            NOT_WRITTEN
        );
        assert_eq!(
            run(
                "#table(columns: 2, table.cell(colspan: 2)[a|], [b], [c])",
                Change::RowBelow
            ),
            MERGED
        );
        // The innermost table, and one's own that has columns.
        assert_eq!(
            run(
                "#table(columns: 1, [#three(columns: 1, [a|])])",
                Change::RowBelow
            ),
            "#table(columns: 1, [#three(columns: 1, [a], [|])])"
        );
        let fill = "#table(columns: 1, table.cell(fill: red)[a|], [b])";
        assert!(run(fill, Change::MoveDown).contains("[b], table.cell(fill: red)[a|]"));
    }

    #[test]
    fn knows_what_is_no_table_or_said_elsewhere() {
        for (text, why) in [
            ("#set table(columns: 3)\n#table([a|], [b], [c])", SET),
            (
                "#show table: set table(columns: 3)\n#table([a|], [b], [c])",
                SET,
            ),
            (
                "#import table: cell\n#table(columns: 2, cell(colspan: 2)[a|], [b], [c])",
                MERGED,
            ),
            ("#table(columns: 2, [Name|])[Value]", MIXED),
            ("#page(columns: 2)[a|]", "The cursor isn't in a table."),
            (
                "#subpar.grid(figure([a|]), <a>, figure([b]), <b>, columns: 2)",
                "The cursor isn't in a table.",
            ),
        ] {
            assert_eq!(run(text, Change::RowBelow), why, "{text}");
        }
        // One that says it itself isn't bothered.
        assert_eq!(
            run(
                "#set table(columns: 3)\n#table(columns: 1, [a|])",
                Change::RowBelow
            ),
            "#set table(columns: 3)\n#table(columns: 1, [a], [|])",
        );
        assert_eq!(
            run("#set table(stroke: none)\n#table([a|])", Change::RowBelow),
            "#set table(stroke: none)\n#table([a], [|])",
        );
        // The row that isn't finished gets no cell, and the cursor stays.
        assert_eq!(
            run(
                "#table(\n  columns: 2,\n  [a], [b],\n  [c|],\n)",
                Change::ColumnRight
            ),
            "#table(\n  columns: 3,\n  [a], [], [b],\n  [|c],\n)",
        );
    }

    #[test]
    fn keeps_comments_beside_what_they_are_about() {
        // Those between other rows stay when the last one goes.
        assert_eq!(
            run(
                "#table(\n  columns: 2,\n  [a], [b], // one\n  // [old], [row],\n  [c], [d|]\n)",
                Change::DeleteRow
            ),
            "#table(\n  columns: 2,\n  [a], [|b], // one\n  // [old], [row],\n)",
        );
        assert_eq!(
            run(
                "#table(columns: 2, // two\n  [a], // the first\n  [b|])",
                Change::DeleteColumn
            ),
            "#table(columns: 1, // two\n  [|a], // the first\n  )",
        );
        assert_eq!(
            run(
                "#table(columns: (1fr, // wide\n  auto), [a], [b|])",
                Change::DeleteColumn
            ),
            "#table(columns: (1fr, // wide\n  ), [|a])",
        );
        // One beside a row goes where the row goes.
        let rows =
            "#table(\n  columns: 1,\n  [a|], // one\n  [b], // number two\n  [c] // three\n)";
        assert_eq!(
            run(rows, Change::MoveDown),
            "#table(\n  columns: 1,\n  [b], // number two\n  [a|], // one\n  [c] // three\n)",
        );
        assert_eq!(
            run(rows, Change::RowBelow),
            "#table(\n  columns: 1,\n  [a], // one\n  [|],\n  [b], // number two\n  [c] // three\n)",
        );
        assert_eq!(
            run(rows, Change::DeleteRow),
            "#table(\n  columns: 1,\n  [|b], // number two\n  [c] // three\n)",
        );
        assert_eq!(
            run(
                "#table(\n  columns: 1,\n  [b],\n  [c|] // three\n)",
                Change::RowBelow
            ),
            "#table(\n  columns: 1,\n  [b],\n  [c], // three\n  [|]\n)",
        );
    }

    #[test]
    fn puts_rows_below_a_header_with_its_cells_after_it() {
        for header in [
            "table.header",
            "table.header(repeat: false)",
            "std.table.header",
            "header",
        ] {
            assert_eq!(
                run(
                    &format!("#table(columns: 2, {header}[*A*][*B*|], [c], [d])"),
                    Change::RowBelow
                ),
                format!("#table(columns: 2, {header}[*A*][*B*], [], [|], [c], [d])"),
            );
        }
    }

    /// Tables written in all sorts of ways, against what the change does to a grid.
    #[test]
    fn does_the_same_as_to_a_grid() {
        let mut seed = 7u64;
        let mut pick = |n: usize| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as usize % n
        };
        let mut done = 0;
        for _ in 0..20_000 {
            let (columns, rows) = (1 + pick(4), 1 + pick(4));
            let gaps = [
                ",",
                ", ",
                ",\n  ",
                " , ",
                ", // [x], (\n  ",
                " /* , */, ",
                ",\n\n  ",
            ];
            let (within, between) = (gaps[pick(gaps.len())], gaps[pick(gaps.len())]);
            let has_header = rows > 1 && pick(3) == 0;
            // Cells can also come after the parentheses, if they're blocks.
            let header_trails = has_header && pick(2) == 0;
            let body_trails = pick(6) == 0;
            let mut grid: Vec<Vec<String>> = vec![];
            for r in 0..rows {
                let forms = [
                    "[@]",
                    "[@ é, (]",
                    "$ @ $",
                    "\"@\"",
                    "[_@_ \n]",
                    "table.cell(fill: red)[@]",
                ];
                let is_header = has_header && r == 0;
                let trails = if is_header {
                    header_trails
                } else {
                    body_trails
                };
                let kinds = if trails { 2 } else { forms.len() };
                let cell = |c, form: usize| forms[form].replace('@', &format!("{r}x{c}"));
                grid.push((0..columns).map(|c| cell(c, pick(kinds))).collect());
            }
            let array =
                |one: &str, last: &str| format!("({}{last})", vec![one; columns].join(", "));
            let mut args = vec![match pick(4) {
                0 => format!("columns: {columns}"),
                1 => format!("columns: (1fr,) * {columns}"),
                2 => format!("columns: {}", array("auto", ",")),
                _ => format!(
                    "columns: {}",
                    array("2cm", if columns == 1 { "," } else { "" })
                ),
            }];
            if pick(2) == 0 {
                args.push(format!("align: {}", array("left", ",")));
            }
            if pick(2) == 0 {
                args.push(format!("rows: ({})", "1cm, ".repeat(rows)));
            }
            if pick(3) == 0 {
                args.push("stroke: none".to_string());
            }
            let mut lines: Vec<String> = grid.iter().map(|row| row.join(within)).collect();
            if header_trails {
                let start = ["table.header", "table.header(repeat: false)"][pick(2)];
                lines[0] = format!("{start}{}", grid[0].concat());
            } else if has_header {
                lines[0] = format!("table.header({}{})", lines[0], ["", ","][pick(2)]);
            }
            let body = if body_trails {
                lines.truncate(usize::from(has_header));
                grid[usize::from(has_header)..].concat().concat()
            } else {
                String::new()
            };
            args.extend(lines);
            let end = ["", ",", "\n", ",\n", ", // end\n", " // end\n"][pick(6)];
            let text = format!("é #table({}{end}){body} z", args.join(between));

            let (r, c) = (pick(rows), pick(columns));
            let at = text.find(&format!("{r}x{c}")).unwrap();
            let source = Source::detached(text.clone());
            assert!(source.root().errors_and_warnings().0.is_empty(), "{text}");
            let offset = source.lines().byte_to_utf16(at).unwrap() as u32;
            let what = [
                Change::RowAbove,
                Change::RowBelow,
                Change::ColumnLeft,
                Change::ColumnRight,
                Change::DeleteRow,
                Change::DeleteColumn,
                Change::MoveUp,
                Change::MoveDown,
                Change::MoveLeft,
                Change::MoveRight,
            ][pick(10)];
            let changed = match change_at(&source, offset, what) {
                Ok(changed) => changed,
                Err(why) => {
                    assert!(why.contains("only") || why.contains("no "), "{why}\n{text}");
                    continue;
                }
            };
            let empty = "[]".to_string();
            let mut header = usize::from(has_header);
            match what {
                Change::RowAbove | Change::RowBelow => {
                    let to = r + usize::from(what == Change::RowBelow);
                    grid.insert(to, vec![empty; columns]);
                    header += usize::from(to < header);
                }
                Change::ColumnLeft | Change::ColumnRight => {
                    let to = c + usize::from(what == Change::ColumnRight);
                    grid.iter_mut()
                        .for_each(|row| row.insert(to, empty.clone()));
                }
                Change::DeleteRow => {
                    grid.remove(r);
                    header -= usize::from(r < header);
                }
                Change::DeleteColumn => grid.iter_mut().for_each(|row| drop(row.remove(c))),
                Change::MoveUp => grid.swap(r, r - 1),
                Change::MoveDown => grid.swap(r, r + 1),
                Change::MoveLeft => grid.iter_mut().for_each(|row| row.swap(c, c - 1)),
                Change::MoveRight => grid.iter_mut().for_each(|row| row.swap(c, c + 1)),
            }
            let mut new = text.encode_utf16().collect::<Vec<u16>>();
            for edit in changed.edits.iter().rev() {
                new.splice(edit.from..edit.to, edit.insert.encode_utf16());
            }
            let after = Source::detached(String::from_utf16(&new).unwrap());
            let shown = format!("{text}\n->\n{}", after.text());
            assert!(after.root().errors_and_warnings().0.is_empty(), "{shown}");
            let table = find(&after, changed.cursor as u32).unwrap().expect(&shown);
            let cell = |cell: &Item| after.text()[cell.range.clone()].to_string();
            let found: Vec<Vec<String>> = table
                .rows
                .iter()
                .map(|row| row.cells.iter().map(cell).collect())
                .collect();
            assert_eq!(found, grid, "{shown}");
            let first = table.groups[0].is_some();
            let in_header = table
                .rows
                .iter()
                .filter(|row| first && row.group == 0)
                .count();
            assert_eq!(in_header, header, "{shown}");
            for each in &table.by_column {
                assert_eq!(each.len(), table.count, "{shown}");
            }
            assert_eq!(
                after.text().contains("align"),
                !table.by_column.is_empty(),
                "{shown}"
            );
            assert_eq!(
                after.text().contains("rows:"),
                table.by_row.is_some(),
                "{shown}"
            );
            // Comments stay, except beside what's deleted.
            let notes = |text: &str| text.matches("// ").count();
            let gone = notes(&text) - notes(after.text());
            assert!(
                gone == 0 || what == Change::DeleteRow || what == Change::DeleteColumn,
                "{shown}"
            );
            // The cursor is in the cell that moved, or in the new one.
            let (row, column) = match what {
                Change::RowBelow | Change::MoveDown => (r + 1, c),
                Change::MoveUp => (r - 1, c),
                Change::ColumnRight | Change::MoveRight => (r, c + 1),
                Change::MoveLeft => (r, c - 1),
                _ => (r.min(grid.len() - 1), c.min(grid[0].len() - 1)),
            };
            assert_eq!((table.row, table.column), (row, column), "{shown}");
            done += 1;
        }
        assert!(done > 14_000, "{done}");
    }
}
