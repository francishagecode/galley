//! What a function takes, while its call is written: which one it is, its
//! parameters, and the one the cursor is at.
//!
//! This is asked for with every key, so it goes by names alone, and doesn't
//! run the document to find out what a variable or a method is.

use serde::Serialize;
use typst::foundations::{CastInfo, Func, Repr, Value};
use typst::syntax::{ast, LinkedNode, Side, Source, SyntaxKind};
use typst::World;
use typst_ide::{named_items, NamedItem};

use crate::typst_world::EditorWorld;

#[derive(Serialize)]
pub struct Signature {
    name: String,
    /// Where the arguments start and end, with their parentheses (UTF-16).
    from: u32,
    to: u32,
    params: Vec<Param>,
    /// Which of them is being written, if that's clear.
    active: Option<usize>,
}

#[derive(Serialize)]
struct Param {
    /// As in the function's definition: `body`, `width: auto`, `..rest`.
    label: String,
    #[serde(skip)]
    name: Option<String>,
    named: bool,
    positional: bool,
    #[serde(skip)]
    variadic: bool,
    /// What it can be: "auto | length".
    takes: Option<String>,
    docs: Option<String>,
}

/// The call whose arguments `offset` of `source` is in, if it's known.
pub fn signature(world: &EditorWorld, source: &Source, offset: u32) -> Option<Signature> {
    let lines = source.lines();
    let cursor = lines.utf16_to_byte(offset as usize)?;
    let root = LinkedNode::new(source.root());
    let leaf = root.leaf_at(cursor, Side::Before)?;
    // Without a closing parenthesis, the space at the end isn't in the call.
    let before = || {
        leaf.prev_leaf()
            .filter(|_| leaf.kind() == SyntaxKind::Space)
    };
    let (args, at) =
        arguments_around(leaf.clone(), cursor).or_else(|| arguments_around(before()?, cursor))?;
    let call = args.parent()?;
    let is_set = call.kind() == SyntaxKind::SetRule;
    let callee = call.children().find(|child| {
        matches!(
            child.kind(),
            SyntaxKind::Ident
                | SyntaxKind::FieldAccess
                | SyntaxKind::MathIdent
                | SyntaxKind::MathFieldAccess
        )
    })?;

    let params = match resolve(world, &callee)? {
        Known::Closure(params) => params,
        Known::Value(Value::Func(func)) => params_of(&func, is_set),
        Known::Value(Value::Type(ty)) => params_of(&ty.constructor().ok()?, is_set),
        Known::Value(_) => return None,
    };
    if params.is_empty() {
        return None;
    }
    Some(Signature {
        name: text_of(&callee),
        from: lines.byte_to_utf16(at.open)? as u32,
        to: lines.byte_to_utf16(at.close)? as u32,
        active: active(&params, &at),
        params,
    })
}

fn text_of(node: &LinkedNode) -> String {
    node.get().full_text().to_string()
}

/// Where the cursor is among the arguments.
struct At {
    open: usize,
    close: usize,
    /// How many arguments without a name come before.
    positional: usize,
    /// The name of the argument the cursor is in.
    name: Option<String>,
}

/// The innermost arguments in parentheses around `cursor`. What's in a content or
/// code block within them is a text of its own.
fn arguments_around(leaf: LinkedNode<'_>, cursor: usize) -> Option<(LinkedNode<'_>, At)> {
    let mut node = leaf;
    loop {
        match node.kind() {
            SyntaxKind::Args | SyntaxKind::MathArgs => {
                if let Some(at) = place_in(&node, cursor) {
                    return Some((node, at));
                }
            }
            SyntaxKind::ContentBlock | SyntaxKind::CodeBlock | SyntaxKind::Equation => {
                let range = node.range();
                if range.start < cursor && cursor < range.end {
                    // Math has calls, but the arguments around it aren't its.
                    return None;
                }
            }
            _ => {}
        }
        node = node.parent()?.clone();
    }
}

fn place_in(args: &LinkedNode, cursor: usize) -> Option<At> {
    // One that isn't closed yet is an error to the parser.
    let is_open = |child: &LinkedNode| match child.kind() {
        SyntaxKind::LeftParen => true,
        SyntaxKind::Error => child.leaf_text() == "(",
        _ => false,
    };
    let open = args.children().find(is_open)?.range();
    let closing = args
        .children()
        .find(|child| child.kind() == SyntaxKind::RightParen)
        .map(|child| child.range().end);
    if cursor < open.end || closing.is_some_and(|close| cursor >= close) {
        return None;
    }
    let close = closing.unwrap_or(args.range().end.max(cursor));
    let mut at = At {
        open: open.start,
        close,
        positional: 0,
        name: None,
    };
    let mut given = false; // whether there's an argument since the last comma
    for child in args.children() {
        let range = child.range();
        let kind = child.kind();
        if range.start >= cursor && kind != SyntaxKind::Named {
            break;
        }
        match kind {
            SyntaxKind::Comma | SyntaxKind::Semicolon => {
                at.positional += usize::from(given);
                given = false;
                at.name = None;
            }
            SyntaxKind::Named => {
                if range.start > cursor {
                    break;
                }
                let name = child.children().next();
                at.name = name.map(|name| text_of(&name));
            }
            _ if kind.is_trivia() || is_open(&child) => {}
            _ => given = true,
        }
    }
    Some(at)
}

fn active(params: &[Param], at: &At) -> Option<usize> {
    if let Some(name) = &at.name {
        return params
            .iter()
            .position(|param| param.named && param.name.as_ref() == Some(name));
    }
    let mut before = at.positional;
    params.iter().position(|param| {
        if !param.positional {
            return false;
        }
        if before == 0 || param.variadic {
            return true;
        }
        before -= 1;
        false
    })
}

enum Known {
    /// Defined in this file, so there's its text but no value.
    Closure(Vec<Param>),
    Value(Value),
}

fn resolve(world: &EditorWorld, callee: &LinkedNode) -> Option<Known> {
    match callee.kind() {
        SyntaxKind::Ident | SyntaxKind::MathIdent => {
            let name = callee.get().full_text();
            // The outer option is whether there's one, the inner whether it's known.
            let local = named_items(world, callee.clone(), |item| match item {
                NamedItem::Fn(ident) if *ident.get() == name => {
                    Some(closure(callee, ident).map(Known::Closure))
                }
                NamedItem::Var(ident) if *ident.get() == name => Some(None),
                NamedItem::Module(it, _, module) if *it == name => {
                    Some(module.map(|module| Known::Value(Value::Module(module.clone()))))
                }
                NamedItem::Import(it, _, value) if *it == name => {
                    Some(value.map(|value| Known::Value(value.clone())))
                }
                _ => None,
            });
            if let Some(found) = local {
                return found;
            }
            let library = world.library();
            let scope = match callee.kind() {
                SyntaxKind::MathIdent => library.math.scope(),
                _ => library.global.scope(),
            };
            Some(Known::Value(scope.get(&name)?.read().clone()))
        }
        SyntaxKind::FieldAccess | SyntaxKind::MathFieldAccess => {
            let target = callee.children().next()?;
            let field = callee.children().next_back()?.get().full_text();
            let Known::Value(value) = resolve(world, &target)? else {
                return None;
            };
            let binding = match &value {
                Value::Module(module) => module.scope().get(&field)?,
                Value::Func(func) => func.scope()?.get(&field)?,
                Value::Type(ty) => ty.scope().get(&field)?,
                _ => return None,
            };
            Some(Known::Value(binding.read().clone()))
        }
        _ => None,
    }
}

/// The parameters of a function defined in the same file, from its text.
fn closure(near: &LinkedNode, name: ast::Ident) -> Option<Vec<Param>> {
    use typst::syntax::ast::AstNode;
    let mut root = near.clone();
    while let Some(parent) = root.parent() {
        root = parent.clone();
    }
    let ident = root.find(name.span())?;
    let closure = ident.parent()?;
    let params = closure.cast::<ast::Closure>()?.params();
    let param = |label: String, name: Option<&str>| Param {
        label: short(&label),
        name: name.map(str::to_string),
        named: false,
        positional: false,
        variadic: false,
        takes: None,
        docs: None,
    };
    Some(
        params
            .children()
            .map(|child| match child {
                ast::Param::Pos(pattern) => Param {
                    positional: true,
                    ..param(pattern.to_untyped().full_text().to_string(), None)
                },
                ast::Param::Named(named) => Param {
                    named: true,
                    ..param(
                        named.to_untyped().full_text().to_string(),
                        Some(named.name().as_str()),
                    )
                },
                ast::Param::Spread(spread) => Param {
                    positional: true,
                    variadic: true,
                    ..param(spread.to_untyped().full_text().to_string(), None)
                },
            })
            .collect(),
    )
}

fn params_of(func: &Func, is_set: bool) -> Vec<Param> {
    func.params()
        .filter(|param| !is_set || param.settable())
        .map(|param| {
            let name = param.name().unwrap_or("");
            let label = match param.default() {
                _ if param.variadic() => format!("..{name}"),
                Some(value) if param.named() => format!("{name}: {}", value.repr()),
                _ if param.named() && !param.positional() => format!("{name}:"),
                _ => name.to_string(),
            };
            let native = param.to_native();
            Param {
                label: short(&label),
                name: Some(name.to_string()),
                named: param.named(),
                positional: param.positional(),
                variadic: param.variadic(),
                takes: native.and_then(|native| takes(&native.input)),
                docs: native.map(|native| first_sentence(native.docs)),
            }
        })
        .collect()
}

const MOST_KINDS: usize = 8;

fn takes(input: &CastInfo) -> Option<String> {
    let mut kinds: Vec<String> = vec![];
    input.walk(|info| {
        let kind = match info {
            CastInfo::Any => "any".into(),
            CastInfo::Value(value, _) => value.repr().to_string(),
            CastInfo::Type(ty) => ty.to_string(),
            CastInfo::Union(_) => return,
        };
        if !kinds.contains(&kind) {
            kinds.push(kind);
        }
    });
    if kinds.len() > MOST_KINDS {
        kinds.truncate(MOST_KINDS);
        kinds.push("…".into());
    }
    (!kinds.is_empty()).then(|| kinds.join(" | "))
}

const LONGEST: usize = 48;

/// On one line, and not too long.
fn short(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= LONGEST {
        return line;
    }
    line.chars().take(LONGEST - 1).chain(['…']).collect()
}

/// The first sentence of Typst's own documentation, without its markup.
fn first_sentence(docs: &str) -> String {
    let paragraph = docs.trim_start().split("\n\n").next().unwrap_or("");
    let mut plain = String::new();
    let mut rest = paragraph;
    // A link is `[text]($target)`.
    while let Some(start) = rest.find('[') {
        plain.push_str(&rest[..start]);
        let inside = &rest[start + 1..];
        let Some(end) = inside.find(']') else {
            rest = &rest[start..];
            break;
        };
        plain.push_str(&inside[..end]);
        rest = &inside[end + 1..];
        if rest.starts_with('(') {
            rest = rest.find(')').map_or(rest, |close| &rest[close + 1..]);
        }
    }
    plain.push_str(rest);
    let plain = plain.replace(['`', '$'], "");
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    let end = plain
        .match_indices(". ")
        .map(|(i, _)| i + 1)
        // "e.g. " and "i.e. " don't end one.
        .find(|&end| !plain[..end].ends_with("e.g.") && !plain[..end].ends_with("i.e."));
    plain[..end.unwrap_or(plain.len())]
        .trim_end_matches(':')
        .to_string()
}
