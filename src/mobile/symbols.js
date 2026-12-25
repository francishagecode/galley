// The symbols of math that are quicker to point at than to spell.
import { h } from "../dom.js";
import { fuzzyScore } from "../ui.js";
import { contextAt } from "./context.js";
import { typeText } from "./edits.js";
import { openSheet } from "./sheet.js";

const RECENT_KEY = "galley.symbols.v1";

// A glyph and its name in Typst; the name alone is math, `#sym.` and it is text.
const GROUPS = {
  Greek:
    "α alpha β beta γ gamma δ delta ε epsilon ζ zeta η eta θ theta ι iota κ kappa λ lambda μ mu ν nu ξ xi π pi ρ rho σ sigma τ tau υ upsilon φ phi χ chi ψ psi ω omega ϑ theta.alt ϵ epsilon.alt ϕ phi.alt Γ Gamma Δ Delta Θ Theta Λ Lambda Ξ Xi Π Pi Σ Sigma Φ Phi Ψ Psi Ω Omega",
  Operators:
    "± plus.minus ∓ minus.plus × times ÷ div ⋅ dot ∗ ast ∘ compose • bullet ⊕ plus.o ⊖ minus.o ⊗ times.o ⊙ dot.o ∂ partial ∇ nabla ∞ infinity ∝ prop √ sqrt(|) ∑ sum ∏ product ∫ integral ∬ integral.double ∮ integral.cont … dots.h ⋯ dots.h.c ⋮ dots.v ⋱ dots.down ′ prime † dagger ℏ planck ℓ ell",
  Relations:
    "≠ eq.not ≤ lt.eq ≥ gt.eq ≪ lt.double ≫ gt.double ≈ approx ≡ equiv ∼ tilde.op ≃ tilde.eq ≅ tilde.equiv ≔ colon.eq ⊥ perp ∥ parallel ∣ divides ≺ prec ≻ succ",
  Arrows:
    "→ arrow.r ← arrow.l ↑ arrow.t ↓ arrow.b ↔ arrow.l.r ⇒ arrow.r.double ⇐ arrow.l.double ⇔ arrow.l.r.double ↦ arrow.r.bar ⟶ arrow.r.long ↪ arrow.r.hook ⇀ harpoon.rt ⇌ harpoons.rtlb ↗ arrow.tr ↘ arrow.br",
  "Sets and logic":
    "∈ in ∉ in.not ∋ in.rev ⊂ subset ⊆ subset.eq ⊃ supset ⊇ supset.eq ∪ union ∩ inter ∖ without ∅ emptyset ∀ forall ∃ exists ∄ exists.not ¬ not ∧ and ∨ or ⊢ tack.r ⊨ models ⊤ top ∴ therefore ∵ because ℕ NN ℤ ZZ ℚ QQ ℝ RR ℂ CC 𝔽 FF ℙ PP 𝔼 EE",
  Accents:
    'x̂ hat(|) x̃ tilde(|) x̄ macron(|) x⃗ arrow(|) ẋ dot(|) ẍ dot.double(|) x̲ underline(|) x̅ overline(|) 𝐱 bold(|) 𝒳 cal(|) 𝔵 frak(|) 𝕏 bb(|) x upright(|) “ ” "|"',
};

const symbols = Object.entries(GROUPS).flatMap(([group, list]) => {
  const parts = list.replace("“ ”", "“”").split(" ");
  return Array.from({ length: parts.length / 2 }, (_, i) => ({
    group,
    glyph: parts[i * 2],
    name: parts[i * 2 + 1],
  }));
});

function recent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) ?? [];
  } catch {
    return [];
  }
}

export function openSymbols(view, { haptic }) {
  const math = contextAt(view.state).mode === "math";
  // `#sym` has the symbols, but not math's functions.
  const usable = math ? symbols : symbols.filter((s) => !/[("]|^([A-Z])\1$/.test(s.name));

  function pick({ glyph, name }) {
    haptic();
    const names = [name, ...recent().filter((n) => n !== name)].slice(0, 14);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(names));
    } catch {}
    sheet.close();
    const { head } = view.state.selection.main;
    const before = view.state.sliceDoc(Math.max(0, head - 1), head);
    // Letters run together would be another name.
    const gap = math && /[\p{L}\d]/u.test(before) ? " " : "";
    const text = math ? (name.includes("|") ? name : `${name} `) : glyph;
    view.dispatch(typeText(view.state, gap + text));
  }

  const button = (symbol) =>
    h(
      "button",
      { type: "button", class: "symbol", "aria-label": symbol.name, title: symbol.name, on: { click: () => pick(symbol) } }, // prettier-ignore
      symbol.glyph,
    );
  const section = (title, list) =>
    list.length && [
      h("h3", { class: "sheet-label" }, title),
      h("div", { class: "symbol-grid" }, ...list.map(button)),
    ];

  const search = h("input", {
    type: "search",
    class: "sheet-input",
    placeholder: "Find a symbol",
    "aria-label": "Find a symbol",
    autocapitalize: "off",
  });
  const list = h("div", {});
  function draw() {
    const query = search.value.trim();
    if (query) {
      const found = usable
        .map((s) => ({ s, score: s.glyph === query ? 99 : fuzzyScore(query, s.name) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.s);
      list.replaceChildren(
        ...(section(found.length ? "Found" : "", found) || [
          h("p", { class: "sheet-hint" }, "No symbol is called that."),
        ]),
      );
      return;
    }
    const last = recent().map((name) => usable.find((s) => s.name === name)).filter(Boolean); // prettier-ignore
    const groups = Object.keys(GROUPS).map((group) => section(group, usable.filter((s) => s.group === group))); // prettier-ignore
    list.replaceChildren(...[section("Recent", last), ...groups].filter(Boolean).flat());
  }
  search.addEventListener("input", draw);
  draw();
  const sheet = openSheet({ title: "Symbols", className: "is-tall", body: [search, list] });
}
