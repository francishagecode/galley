//! What a document is made of, for the visual editor: its headings, emphasis,
//! lists, equations, calls and so on, each with where it is in the text. It
//! comes from Typst's own parser, so the editor never disagrees with the
//! compiler about what something is.
//!
//! Only markup is described, and markup in calls (`#figure(caption: [...])`):
//! that's what can be edited as text. Code is a node without children.
//!
//! Positions are UTF-16 offsets, as the editor counts them.

use std::collections::VecDeque;

use serde::Serialize;
use typst::syntax::ast;
use typst::syntax::{LinkedNode, Source, SyntaxKind};

/// A piece of markup. Names are short because a book has thousands of these.
#[derive(Serialize, Default)]
pub struct Node {
    /// What it is (see `markup` and `embedded`).
    k: &'static str,
    /// Where it is, from its first marker to its last. A call or other code
    /// includes the `#`, and the `;` ending it if there is one.
    f: u32,
    t: u32,
    /// What's between its markers: a heading's text, what's in bold.
    #[serde(skip_serializing_if = "Option::is_none")]
    b: Option<[u32; 2]>,
    /// The term of a term list's item, or the language of raw text.
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<[u32; 2]>,
    /// A heading's level, or the number a list item is given.
    #[serde(skip_serializing_if = "Option::is_none")]
    n: Option<u64>,
    /// The function a call calls, the character an escape or shorthand stands
    /// for, the name of a label or reference.
    #[serde(skip_serializing_if = "Option::is_none")]
    s: Option<String>,
    /// An equation or raw text on lines of its own.
    #[serde(skip_serializing_if = "is_false")]
    block: bool,
    /// A call's arguments.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    a: Vec<Arg>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    c: Vec<Node>,
}

/// An argument of a call.
#[derive(Serialize, Default)]
struct Arg {
    /// Its name, when it's named.
    #[serde(skip_serializing_if = "Option::is_none")]
    n: Option<String>,
    /// Where the argument is, with its name.
    f: u32,
    t: u32,
    /// Where its value is.
    v: [u32; 2],
    /// What its value is: "str", "content", "call", or "code" for the rest.
    k: &'static str,
    /// The text of a string, or code as it's written.
    #[serde(skip_serializing_if = "Option::is_none")]
    s: Option<String>,
    /// A content block after the parentheses: `#strong[this]`.
    #[serde(skip_serializing_if = "is_false")]
    after: bool,
    /// The value, for content and calls.
    #[serde(skip_serializing_if = "Option::is_none")]
    c: Option<Box<Node>>,
}

fn is_false(b: &bool) -> bool {
    !b
}

/// Whether two ranges are the same but for being `by` further on.
fn moved(a: [u32; 2], b: [u32; 2], by: i64) -> bool {
    a.iter()
        .zip(b)
        .all(|(a, b)| i64::from(*a) + by == i64::from(b))
}

fn moved_option(a: Option<[u32; 2]>, b: Option<[u32; 2]>, by: i64) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => moved(a, b, by),
        (None, None) => true,
        _ => false,
    }
}

impl Node {
    /// Whether `other` is this node, `by` further on in the text.
    fn is_moved(&self, other: &Node, by: i64) -> bool {
        self.k == other.k
            && moved([self.f, self.t], [other.f, other.t], by)
            && moved_option(self.b, other.b, by)
            && moved_option(self.x, other.x, by)
            && self.n == other.n
            && self.s == other.s
            && self.block == other.block
            && self.a.len() == other.a.len()
            && self.c.len() == other.c.len()
            && self.a.iter().zip(&other.a).all(|(a, b)| a.is_moved(b, by))
            && self.c.iter().zip(&other.c).all(|(a, b)| a.is_moved(b, by))
    }
}

impl Arg {
    fn is_moved(&self, other: &Arg, by: i64) -> bool {
        self.n == other.n
            && self.k == other.k
            && self.s == other.s
            && self.after == other.after
            && moved([self.f, self.t], [other.f, other.t], by)
            && moved(self.v, other.v, by)
            && match (&self.c, &other.c) {
                (Some(a), Some(b)) => a.is_moved(b, by),
                (None, None) => true,
                _ => false,
            }
    }
}

/// How many structures are kept to compare with: the editor may have asked a
/// few times more since the one that it has.
const KEPT: usize = 6;

/// Describes a text as it's edited. The structure of a book is large, and each
/// key only changes a little of it: that's all that is sent.
#[derive(Default)]
pub struct Structures {
    last: u64,
    kept: VecDeque<(u64, u32, Vec<Node>)>,
}

/// What became of the nodes of an earlier structure: those from `from` to `to`
/// were replaced by `nodes`, and the ones after only moved.
#[derive(Serialize)]
struct Update<'a> {
    id: u64,
    /// The structure it is about, or none when `nodes` is all there is.
    since: Option<u64>,
    /// How many nodes that had.
    count: usize,
    from: usize,
    to: usize,
    nodes: &'a [Node],
}

impl Structures {
    /// The structure of `text`, as what changed `since` an earlier one if that's
    /// still known. What's at `touched`, where the text was edited, is always sent.
    pub fn update(
        &mut self,
        text: &str,
        since: Option<u64>,
        touched: Option<[u32; 2]>,
    ) -> serde_json::Result<String> {
        let length = text.encode_utf16().count() as u32;
        let nodes = structure(text);
        self.last += 1;
        let id = self.last;
        let old = self.kept.iter().find(|(id, ..)| Some(*id) == since);
        let json = match old {
            Some((_, old_length, old)) => {
                let by = i64::from(length) - i64::from(*old_length);
                let most = old.len().min(nodes.len());
                let same = |n: &usize| old[*n].is_moved(&nodes[*n], 0);
                let before = (0..most).take_while(same).count();
                let same = |n: &usize| old[old.len() - n].is_moved(&nodes[nodes.len() - n], by);
                let after = (1..=most - before).take_while(same).count();
                // The ones beside a change are sent too: what the editor has made
                // of them while it was typed may not be the same.
                let [start, end] = touched.unwrap_or([length, 0]);
                let untouched = nodes.partition_point(|n| n.t < start);
                let before = before.saturating_sub(1).min(untouched);
                let untouched = nodes.len() - nodes.partition_point(|n| n.f <= end);
                let after = after.saturating_sub(1).min(untouched);
                serde_json::to_string(&Update {
                    id,
                    since,
                    count: old.len(),
                    from: before,
                    to: old.len() - after,
                    nodes: &nodes[before..nodes.len() - after],
                })
            }
            None => serde_json::to_string(&Update {
                id,
                since: None,
                count: 0,
                from: 0,
                to: 0,
                nodes: &nodes,
            }),
        };
        if self.kept.len() == KEPT {
            self.kept.pop_front();
        }
        self.kept.push_back((id, length, nodes));
        json
    }
}

pub fn structure(text: &str) -> Vec<Node> {
    let source = Source::detached(text);
    let root = LinkedNode::new(source.root());
    let mut out = Vec::new();
    markup(&At(&source), &root, &mut out);
    out
}

/// Turns byte offsets into the editor's.
struct At<'a>(&'a Source);

impl At<'_> {
    fn pos(&self, byte: usize) -> u32 {
        self.0.lines().byte_to_utf16(byte).unwrap_or(0) as u32
    }

    fn range(&self, node: &LinkedNode) -> [u32; 2] {
        let r = node.range();
        [self.pos(r.start), self.pos(r.end)]
    }

    fn node(&self, k: &'static str, node: &LinkedNode) -> Node {
        let [f, t] = self.range(node);
        Node {
            k,
            f,
            t,
            ..Default::default()
        }
    }
}

fn child<'a>(node: &LinkedNode<'a>, kind: SyntaxKind) -> Option<LinkedNode<'a>> {
    node.children().find(|c| c.kind() == kind)
}

fn last_child<'a>(node: &LinkedNode<'a>, kind: SyntaxKind) -> Option<LinkedNode<'a>> {
    node.children().rfind(|c| c.kind() == kind)
}

/// The children of a markup node.
fn markup(at: &At, node: &LinkedNode, out: &mut Vec<Node>) {
    let kids: Vec<LinkedNode> = node.children().collect();
    let mut i = 0;
    while i < kids.len() {
        let kid = &kids[i];
        i += 1;
        match kid.kind() {
            // Two or more line breaks: a new paragraph.
            SyntaxKind::Parbreak => out.push(at.node("par", kid)),
            // One line break in a paragraph, which is a space.
            SyntaxKind::Space if kid.leaf_text().contains('\n') => out.push(at.node("soft", kid)),
            SyntaxKind::Linebreak => out.push(at.node("br", kid)),
            SyntaxKind::Escape => out.push(Node {
                s: kid.cast::<ast::Escape>().map(|e| e.get().to_string()),
                ..at.node("esc", kid)
            }),
            SyntaxKind::Shorthand => out.push(Node {
                s: kid.cast::<ast::Shorthand>().map(|e| e.get().to_string()),
                ..at.node("esc", kid)
            }),
            SyntaxKind::SmartQuote => out.push(at.node("quote", kid)),
            SyntaxKind::LineComment | SyntaxKind::BlockComment => out.push(Node {
                block: kid.kind() == SyntaxKind::BlockComment,
                ..at.node("comment", kid)
            }),
            SyntaxKind::Strong => delimited(at, "strong", SyntaxKind::Star, kid, out),
            SyntaxKind::Emph => delimited(at, "emph", SyntaxKind::Underscore, kid, out),
            SyntaxKind::Link => out.push(at.node("link", kid)),
            SyntaxKind::Label => out.push(Node {
                s: kid.cast::<ast::Label>().map(|l| l.get().to_string()),
                ..at.node("label", kid)
            }),
            SyntaxKind::Ref => {
                let mut node = at.node("ref", kid);
                node.s = kid.cast::<ast::Ref>().map(|r| r.target().to_string());
                if let Some(block) = child(kid, SyntaxKind::ContentBlock) {
                    node.c.push(content(at, &block));
                }
                out.push(node);
            }
            SyntaxKind::Raw => out.extend(raw(at, kid)),
            SyntaxKind::Equation => out.extend(equation(at, kid)),
            SyntaxKind::Heading => {
                let mut node = at.node("heading", kid);
                node.n = kid.cast::<ast::Heading>().map(|h| h.depth().get() as u64);
                body(at, kid, &mut node);
                out.push(node);
            }
            SyntaxKind::ListItem => out.push(item(at, "list", kid)),
            SyntaxKind::EnumItem => {
                let mut node = item(at, "enum", kid);
                node.n = kid.cast::<ast::EnumItem>().and_then(|e| e.number());
                out.push(node);
            }
            SyntaxKind::TermItem => {
                let mut node = item(at, "term", kid);
                if let Some(term) = child(kid, SyntaxKind::Markup) {
                    node.x = Some(at.range(&term));
                    let mut inner = Vec::new();
                    markup(at, &term, &mut inner);
                    inner.append(&mut node.c);
                    node.c = inner;
                }
                out.push(node);
            }
            SyntaxKind::Hash => {
                let Some(expr) = kids.get(i) else { continue };
                if expr.kind() == SyntaxKind::Error {
                    continue;
                }
                i += 1;
                let mut end = expr.range().end;
                if let Some(semi) = kids.get(i).filter(|k| k.kind() == SyntaxKind::Semicolon) {
                    end = semi.range().end;
                    i += 1;
                }
                if is_broken(expr) {
                    continue; // half-typed: it's shown as it's written
                }
                let mut node = embedded(at, expr);
                node.f = at.pos(kid.offset());
                node.t = at.pos(end);
                out.push(node);
            }
            _ => {}
        }
    }
}

/// Whether there's a mistake in the code of `node`. One in markup in it, such as
/// an emphasis that isn't closed yet, is that markup's own.
fn is_broken(node: &LinkedNode) -> bool {
    node.kind() == SyntaxKind::Error
        || (node.get().diagnosis().errors
            && node
                .children()
                .any(|kid| kid.kind() != SyntaxKind::Markup && is_broken(&kid)))
}

/// Strong or emphasized text. One that isn't closed (yet) is only its marker,
/// which is shown, and what comes after.
fn delimited(at: &At, k: &'static str, mark: SyntaxKind, kid: &LinkedNode, out: &mut Vec<Node>) {
    let marks: Vec<_> = kid.children().filter(|c| c.kind() == mark).collect();
    let mut inner = Vec::new();
    if let Some(text) = child(kid, SyntaxKind::Markup) {
        markup(at, &text, &mut inner);
    }
    if let [open, close] = &marks[..] {
        out.push(Node {
            b: Some([at.pos(open.range().end), at.pos(close.offset())]),
            c: inner,
            ..at.node(k, kid)
        });
    } else {
        out.append(&mut inner);
    }
}

/// Fills in what a heading or list item holds: its last markup. An empty one
/// ends where its text would start.
fn body(at: &At, kid: &LinkedNode, node: &mut Node) {
    if let Some(text) = last_child(kid, SyntaxKind::Markup) {
        node.b = Some(at.range(&text));
        markup(at, &text, &mut node.c);
    } else {
        node.b = Some([node.t, node.t]);
    }
}

fn item(at: &At, k: &'static str, kid: &LinkedNode) -> Node {
    let mut node = at.node(k, kid);
    body(at, kid, &mut node);
    node
}

fn raw(at: &At, kid: &LinkedNode) -> Option<Node> {
    let marks: Vec<_> = kid
        .children()
        .filter(|c| c.kind() == SyntaxKind::RawDelim)
        .collect();
    let [open, close] = &marks[..] else {
        return None;
    };
    Some(Node {
        b: Some([at.pos(open.range().end), at.pos(close.offset())]),
        x: child(kid, SyntaxKind::RawLang).map(|l| at.range(&l)),
        block: kid.cast::<ast::Raw>().is_some_and(|r| r.block()),
        ..at.node("raw", kid)
    })
}

fn equation(at: &At, kid: &LinkedNode) -> Option<Node> {
    let marks: Vec<_> = kid
        .children()
        .filter(|c| c.kind() == SyntaxKind::Dollar)
        .collect();
    let [open, close] = &marks[..] else {
        return None;
    };
    Some(Node {
        b: Some([at.pos(open.range().end), at.pos(close.offset())]),
        block: kid.cast::<ast::Equation>().is_some_and(|e| e.block()),
        ..at.node("math", kid)
    })
}

fn content(at: &At, block: &LinkedNode) -> Node {
    let mut node = at.node("content", block);
    node.b = Some([node.f + 1, (node.t - 1).max(node.f + 1)]);
    if let Some(text) = child(block, SyntaxKind::Markup) {
        markup(at, &text, &mut node.c);
    }
    node
}

/// The expression after a `#`.
fn embedded(at: &At, expr: &LinkedNode) -> Node {
    let named = |k| Node {
        s: Some(expr.get().full_text().to_string()),
        ..at.node(k, expr)
    };
    match expr.kind() {
        SyntaxKind::FuncCall => call(at, expr),
        SyntaxKind::Ident | SyntaxKind::FieldAccess => named("name"),
        SyntaxKind::ContentBlock => content(at, expr),
        SyntaxKind::Str => Node {
            s: expr.cast::<ast::Str>().map(|s| s.get().to_string()),
            ..at.node("str", expr)
        },
        // What sets a document up rather than being part of its text.
        SyntaxKind::LetBinding
        | SyntaxKind::DestructAssignment
        | SyntaxKind::SetRule
        | SyntaxKind::ShowRule
        | SyntaxKind::ModuleImport => at.node("setup", expr),
        SyntaxKind::ModuleInclude => Node {
            s: child(expr, SyntaxKind::Str)
                .and_then(|s| s.cast::<ast::Str>().map(|s| s.get().to_string())),
            ..at.node("include", expr)
        },
        _ => at.node("code", expr),
    }
}

/// Whether a call only changes a value, `#args.insert("size", 2em)` or
/// `#counter(page).update(1)`, and shows nothing.
fn changes_something(call: &LinkedNode) -> bool {
    let Some(ast::Expr::FieldAccess(callee)) = call.cast::<ast::FuncCall>().map(|c| c.callee())
    else {
        return false;
    };
    matches!(
        callee.field().as_str(),
        "insert" | "push" | "step" | "update"
    )
}

fn call(at: &At, expr: &LinkedNode) -> Node {
    if changes_something(expr) {
        return at.node("setup", expr);
    }
    let mut node = at.node("call", expr);
    node.s = expr
        .children()
        .next()
        .map(|callee| callee.get().full_text().to_string());
    let Some(args) = last_child(expr, SyntaxKind::Args) else {
        return node;
    };
    let mut closed = child(&args, SyntaxKind::LeftParen).is_none();
    for kid in args.children() {
        match kid.kind() {
            SyntaxKind::RightParen => closed = true,
            SyntaxKind::LeftParen | SyntaxKind::Comma | SyntaxKind::Space => {}
            SyntaxKind::LineComment | SyntaxKind::BlockComment => {}
            SyntaxKind::Named => {
                let name = kid.children().next().map(|n| n.leaf_text().to_string());
                let mut value = kid.children().filter(|c| c.cast::<ast::Expr>().is_some());
                if let Some(value) = value.next_back() {
                    let mut arg = argument(at, &value);
                    arg.n = name;
                    [arg.f, arg.t] = at.range(&kid);
                    node.a.push(arg);
                }
            }
            _ => {
                let mut arg = argument(at, &kid);
                arg.after = closed && kid.kind() == SyntaxKind::ContentBlock;
                node.a.push(arg);
            }
        }
    }
    node
}

fn argument(at: &At, value: &LinkedNode) -> Arg {
    let v = at.range(value);
    let arg = Arg {
        f: v[0],
        t: v[1],
        v,
        k: "code",
        ..Default::default()
    };
    match value.kind() {
        SyntaxKind::Str => Arg {
            k: "str",
            s: value.cast::<ast::Str>().map(|s| s.get().to_string()),
            ..arg
        },
        SyntaxKind::ContentBlock => Arg {
            k: "content",
            c: Some(Box::new(content(at, value))),
            ..arg
        },
        SyntaxKind::FuncCall => Arg {
            k: "call",
            c: Some(Box::new(call(at, value))),
            ..arg
        },
        _ => Arg {
            s: Some(value.get().full_text().to_string()),
            ..arg
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The structure written out: kind, the text it covers, and what's inside.
    fn show(text: &str) -> String {
        fn write(text: &str, nodes: &[Node], out: &mut String) {
            for n in nodes {
                if n.k == "soft" || n.k == "par" {
                    continue;
                }
                let slice = |r: [u32; 2]| &text[r[0] as usize..r[1] as usize];
                out.push_str(&format!("{}`{}`", n.k, slice([n.f, n.t])));
                if let Some(b) = n.b {
                    out.push_str(&format!("={}", slice(b)));
                }
                if let Some(s) = &n.s {
                    out.push_str(&format!(" {s}"));
                }
                for a in &n.a {
                    let name = a.n.as_deref().map(|n| format!("{n}:")).unwrap_or_default();
                    out.push_str(&format!(" ({name}{} {})", a.k, slice(a.v)));
                }
                if !n.c.is_empty() {
                    out.push_str(" {");
                    write(text, &n.c, out);
                    out.push('}');
                }
                out.push('\n');
            }
        }
        let mut out = String::new();
        write(text, &structure(text), &mut out);
        out
    }

    #[test]
    fn sends_what_changed() {
        let mut all = Structures::default();
        let mut update = |text: &str, since: Option<u64>| -> serde_json::Value {
            serde_json::from_str(&all.update(text, since, None).unwrap()).unwrap()
        };
        let text = "= A\n\nOne *two*\n\n- three\n\n_four_ and _five_\n\n_six_";
        let first = update(text, None);
        let count = first["nodes"].as_array().unwrap().len();
        assert!(first["since"].is_null());
        let typed = text.replace("three", "three *b*");
        let second = update(&typed, first["id"].as_u64());
        assert_eq!(second["since"], first["id"]);
        assert_eq!(second["count"], count);
        // The list item, and the breaks beside it.
        let nodes = second["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[1]["k"], "list");
        // The first is still known, and one from before that isn't.
        let third = update(text, first["id"].as_u64());
        assert!(third["nodes"].as_array().unwrap().len() <= 2);
        assert!(update(text, Some(99))["since"].is_null());
        // Replaced by the same: the editor still wants to know.
        let id = update(text, None)["id"].as_u64();
        let same: serde_json::Value =
            serde_json::from_str(&all.update(text, id, Some([14, 15])).unwrap()).unwrap();
        assert_eq!(same["nodes"][1]["k"], "par");
    }

    #[test]
    fn describes_markup() {
        assert_eq!(
            show("== A *b*"),
            "heading`== A *b*`=A *b* {strong`*b*`=b\n}\n"
        );
        assert_eq!(show("_a_ `x`"), "emph`_a_`=a\nraw``x``=x\n");
        assert_eq!(show("- one\n- two"), "list`- one`=one\nlist`- two`=two\n");
        assert_eq!(show("/ T: d"), "term`/ T: d`=d\n");
        assert_eq!(show("$x$ and $ y $"), "math`$x$`=x\nmath`$ y $`= y \n");
        assert_eq!(
            show("#counter(page).update(1)"),
            "setup`#counter(page).update(1)`\n"
        );
        assert_eq!(
            show("a -- b \\* <l>"),
            "esc`--` –\nesc`\\*` *\nlabel`<l>` l\n"
        );
        assert_eq!(
            show("see @fig[Abb.]"),
            "ref`@fig[Abb.]` fig {content`[Abb.]`=Abb.\n}\n"
        );
    }

    #[test]
    fn describes_calls_and_their_arguments() {
        assert_eq!(
            show("#underline[a *b*];"),
            "call`#underline[a *b*];` underline (content [a *b*])\n"
        );
        assert_eq!(
            show("#link(\"u\")[t]"),
            "call`#link(\"u\")[t]` link (str \"u\") (content [t])\n"
        );
        assert_eq!(
            show("#figure(image(\"a.png\", width: 5cm), caption: [C])"),
            "call`#figure(image(\"a.png\", width: 5cm), caption: [C])` figure \
             (call image(\"a.png\", width: 5cm)) (caption:content [C])\n"
        );
        assert_eq!(
            show("#set text(red)\n#sym.arrow"),
            "setup`#set text(red)`\nname`#sym.arrow` sym.arrow\n"
        );
        let nodes = structure("#table(columns: 2, [a])[b]");
        let after: Vec<bool> = nodes[0].a.iter().map(|a| a.after).collect();
        assert_eq!(after, [false, false, true]);
    }

    #[test]
    fn leaves_out_what_is_half_typed() {
        assert_eq!(show("a *b"), "");
        assert_eq!(show("a $x"), "");
        assert_eq!(show("#text(re"), "");
        assert_eq!(show("a *b `c`"), "raw``c``=c\n");
        assert_eq!(show("```\nx"), "");
    }

    #[test]
    fn counts_in_utf16() {
        let nodes = structure("é𝒳 *b*");
        assert_eq!((nodes[0].f, nodes[0].t, nodes[0].b), (4, 7, Some([5, 6])));
    }
}
