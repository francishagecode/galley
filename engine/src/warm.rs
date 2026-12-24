//! Compiling again after a small edit.
//!
//! Typst lays a document out over and over until everything that looks at the
//! document itself (page numbers in an outline, references, counters) agrees
//! with what came out, and each compile starts out knowing nothing: that's
//! usually three layouts. After an edit, what the last compile found is nearly
//! always still true. Starting from that takes one layout, and a second one
//! when, say, a page number did change.
//!
//! The result is one that Typst would accept too: it's only done when a layout
//! agrees with itself. If that takes too long, or anything goes wrong on the
//! way, the document is compiled from the start.

use comemo::Track;
use typst::diag::{SourceResult, Warned};
use typst::engine::{Engine, Route, Sink, Traced};
use typst::foundations::{StyleChain, Target, TargetElem};
use typst::introspection::Introspector;
use typst::utils::Protected;
use typst::World;
use typst_layout::PagedDocument;

/// How many layouts to try before starting over.
const TRIES: usize = 3;

/// Compiles what `world` has, which was compiled to `last` before.
pub fn compile(
    world: &dyn World,
    last: Option<&PagedDocument>,
) -> Warned<SourceResult<PagedDocument>> {
    if let Some(done) = last.and_then(|last| from_last(world, last)) {
        return done;
    }
    typst::compile::<PagedDocument>(world)
}

fn from_last(
    world: &dyn World,
    last: &PagedDocument,
) -> Option<Warned<SourceResult<PagedDocument>>> {
    let world = world.track();
    let library = world.library();
    let base = StyleChain::new(&library.styles);
    let target = TargetElem::target.set(Target::Paged).wrap();
    let styles = base.chain(&target);
    let traced = Traced::default();
    let mut sink = Sink::new();

    let main = world.source(world.main()).ok()?;
    let content = typst_eval::eval(
        world,
        library,
        traced.track(),
        sink.track_mut(),
        Route::default().track(),
        &main,
    );
    let content = match content {
        Ok(module) => module.content(),
        // Nothing has been laid out for this.
        Err(errors) => {
            return Some(Warned {
                output: Err(errors),
                warnings: sink.warnings(),
            })
        }
    };

    let mut known: Option<PagedDocument> = None;
    for _ in 0..TRIES {
        let introspector: &dyn Introspector = &**known.as_ref().unwrap_or(last).introspector();
        let constraint = comemo::Constraint::new();
        let mut subsink = Sink::new();
        let mut engine = Engine {
            library,
            world,
            introspector: Protected::new(introspector.track_with(&constraint)),
            traced: traced.track(),
            sink: subsink.track_mut(),
            route: Route::default(),
        };
        let document = typst_layout::layout_document(&mut engine, &content, styles).ok()?;
        if constraint.validate(&**document.introspector() as &dyn Introspector) {
            sink.extend_from_sink(subsink);
            if !sink.delayed().is_empty() {
                return None;
            }
            return Some(Warned {
                output: Ok(document),
                warnings: sink.warnings(),
            });
        }
        known = Some(document);
    }
    None
}
