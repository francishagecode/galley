// The page on a phone: as wide as its text, not its margins; pinched, double-tapped
// and flicked through; and one tap from there back to the words behind it.
import { h } from "../dom.js";
import { createFlow, SIZES } from "./flow.js";
import { icon } from "./icons.js";
import { openSheet } from "./sheet.js";

const BASE = 720; // a page's width at 100 %, see main.js
const LENS_PX_PER_PT = 1.36; // 11 pt text as large as the editor's
const MOST_PX_PER_PT = 1.8; // on a tablet, where a page as wide as that is a poster
const GUTTER = 10; // px kept beside the text

/**
 * Where the ink is on a page, as fractions of its width: `{ left, right }`. Null when
 * the page is empty or fills its width.
 */
function inkOf(img) {
  const width = 120;
  const height = Math.round((width * img.naturalHeight) / img.naturalWidth) || 1;
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(img, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const background = [data[0], data[1], data[2]];
  const inked = (x) => {
    let count = 0;
    for (let y = 0; y < height; y++) {
      const i = (y * width + x) * 4;
      const difference =
        Math.abs(data[i] - background[0]) +
        Math.abs(data[i + 1] - background[1]) +
        Math.abs(data[i + 2] - background[2]);
      if (difference > 24 && ++count > 1) return true;
    }
    return false;
  };
  let left = 0;
  let right = width - 1;
  while (left < width && !inked(left)) left++;
  while (right > left && !inked(right)) right--;
  if (right - left < width * 0.2) return null;
  return { left: left / width, right: (right + 1) / width };
}

export function createReader({ workspace, haptic }) {
  const { settings } = workspace;
  const scroller = document.querySelector(".preview-scroll");
  const preview = document.getElementById("preview");
  const pane = document.querySelector(".preview-pane");
  // "text" (as wide as the text), "page" (as wide as the page), or a zoom in percent.
  let fit = "text";
  let ink = null;
  let lens = false;

  // The document laid out for the screen, when it's only being read.
  const flow = createFlow({
    workspace,
    scroller,
    preview,
    canShow: () => document.body.dataset.mode === "preview",
    onChange() {
      preview.style.transform = preview.style.transformOrigin = "";
      button.hidden = !flow.offered;
      apply();
    },
  });

  const pageWidth = () => Number(preview.firstElementChild?.dataset.vbWidth) || 595;

  /** Brings the zoom in line with `fit` and the room there is. */
  function apply() {
    const room = scroller.clientWidth;
    if (!room) return;
    const most = pageWidth() * MOST_PX_PER_PT;
    let width;
    let shift = 0;
    if (lens) width = pageWidth() * LENS_PX_PER_PT;
    else if (flow.width) width = flow.width;
    else if (typeof fit === "number") width = (BASE * fit) / 100;
    else if (fit === "page") width = room - 2 * GUTTER;
    else if (!ink) width = Math.min(room - 2 * GUTTER, most);
    else {
      const share = ink.right - ink.left;
      width = Math.min((room - 2 * GUTTER) / share, (room - 2 * GUTTER) * 1.9, most);
      shift = ink.left * width - (room - share * width) / 2;
    }
    const fitted = shift > 0 && width > room;
    scroller.classList.toggle("fits-text", fitted);
    preview.style.setProperty("--page-shift", fitted ? `${-Math.round(shift)}px` : "0px");
    const percent = (width / BASE) * 100;
    if (Math.abs(percent - workspace.zoom) > 0.05) keepingPlace(() => workspace.setZoom(percent));
    if (fitted) scroller.scrollLeft = 0; // the shift does that
  }

  /** The point of a page at `x`, `y` in the pane. */
  function placeAt(x, y) {
    const box = scroller.getBoundingClientRect();
    const slots = [...preview.children];
    const slot = slots.find((s) => s.getBoundingClientRect().bottom >= box.top + y) ?? slots.at(-1);
    if (!slot) return null;
    const page = slot.getBoundingClientRect();
    return {
      slot,
      x,
      y,
      atX: (box.left + x - page.left) / page.width,
      atY: (box.top + y - page.top) / page.height,
    };
  }

  function backTo(place) {
    if (!place) return;
    const box = scroller.getBoundingClientRect();
    const page = place.slot.getBoundingClientRect();
    scroller.scrollTop += page.top + place.atY * page.height - box.top - place.y;
    scroller.scrollLeft += page.left + place.atX * page.width - box.left - place.x;
  }

  /** Keeps what's at the top there: in a short text, that may be all there is. */
  function keepingPlace(fn) {
    const place = placeAt(scroller.clientWidth / 2, 0);
    fn();
    backTo(place);
  }

  /** Looks at the first pages with an image for where their text is. */
  function measure() {
    if (flow.width) return;
    const images = [...preview.querySelectorAll(".page img")].slice(0, 3);
    const found = images.map(inkOf).filter(Boolean);
    if (!found.length) return apply();
    // A little more than the ink itself, which is all a wide equation may need.
    const next = {
      left: Math.max(0, Math.min(...found.map((f) => f.left)) - 0.01),
      right: Math.min(1, Math.max(...found.map((f) => f.right)) + 0.01),
    };
    const same = ink && Math.abs(ink.left - next.left) + Math.abs(ink.right - next.right) < 0.03;
    if (same) return;
    ink = next;
    apply();
  }
  let measuring = null;
  new MutationObserver((records) => {
    if (!records.some((r) => [...r.addedNodes].some((node) => node.nodeName === "IMG"))) return;
    clearTimeout(measuring);
    measuring = setTimeout(measure, 120);
  }).observe(preview, { childList: true, subtree: true });
  let resizing = null;
  new ResizeObserver(() => {
    apply();
    clearTimeout(resizing);
    resizing = setTimeout(flow.resized, 250);
  }).observe(scroller);

  /* ----- Laid out for the screen ----- */

  /** Sets the size of the text, and says whether it's another one. */
  function setSize(px) {
    const size = Math.round(Math.max(SIZES[0], Math.min(SIZES[1], px)));
    if (size === settings.readingSize) return false;
    settings.readingSize = size;
    workspace.saveSettings();
    flow.turn();
    return true;
  }

  function setFits(on) {
    if (on === flow.wanted) return;
    settings.readingFits = on;
    workspace.saveSettings();
    flow.setAside(false);
    flow.turn();
  }

  /** How the document is shown while it's read. */
  function displaySheet() {
    const choices = h("div", { class: "phone-modes", role: "radiogroup", "aria-label": "Layout" });
    const size = h("output", {});
    const smaller = h("button", { type: "button", "aria-label": "Smaller text", on: { click: () => step(-1) } }, "A"); // prettier-ignore
    const larger = h("button", { type: "button", "aria-label": "Larger text", on: { click: () => step(1) } }, "A"); // prettier-ignore
    const sizes = h("div", { class: "text-size" }, smaller, size, larger);
    const reflect = () => {
      for (const choice of choices.children) {
        const on = (choice.dataset.fits === "true") === flow.wanted;
        choice.classList.toggle("is-active", on);
        choice.setAttribute("aria-checked", String(on));
      }
      size.textContent = `${settings.readingSize}`;
      smaller.disabled = !flow.wanted || settings.readingSize <= SIZES[0];
      larger.disabled = !flow.wanted || settings.readingSize >= SIZES[1];
      sizes.classList.toggle("is-off", !flow.wanted);
    };
    const step = (by) => {
      haptic();
      setSize(settings.readingSize + by);
      reflect();
    };
    const choose = (fits) => {
      haptic();
      setFits(fits);
      reflect();
    };
    for (const [fits, name, label] of [
      [false, "files", "As printed"],
      [true, "type", "Fits the screen"],
    ]) {
      choices.append(
        h(
          "button",
          { type: "button", role: "radio", "data-fits": String(fits), on: { click: () => choose(fits) } }, // prettier-ignore
          icon(name),
          h("span", {}, label),
        ),
      );
    }
    reflect();
    openSheet({ label: "How it's shown", className: "is-display", body: [choices, sizes] });
  }

  const button = h(
    "button",
    {
      type: "button",
      class: "icon-btn top-display",
      "aria-label": "How it's shown",
      hidden: true,
      on: { click: displaySheet },
    },
    h("span", { "aria-hidden": "true" }, "Aa"),
  );

  /* ----- Fingers ----- */

  let pinch = null;
  const spread = (touches) =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

  scroller.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 2 || lens) return;
    const box = scroller.getBoundingClientRect();
    const x = (e.touches[0].clientX + e.touches[1].clientX) / 2 - box.left;
    const y = (e.touches[0].clientY + e.touches[1].clientY) / 2 - box.top;
    const inner = preview.getBoundingClientRect();
    preview.style.transformOrigin = `${box.left + x - inner.left}px ${box.top + y - inner.top}px`;
    pinch = { from: spread(e.touches), zoom: workspace.zoom, scale: 1, place: placeAt(x, y) };
  });
  scroller.addEventListener(
    "touchmove",
    (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const least = ((scroller.clientWidth * 0.5) / BASE) * 100;
      const wanted = (pinch.zoom * spread(e.touches)) / pinch.from;
      pinch.scale = Math.max(least, Math.min(500, wanted)) / pinch.zoom;
      preview.style.transform = `scale(${pinch.scale})`;
    },
    { passive: false },
  );
  function endPinch(e) {
    if (!pinch || e.touches.length > 1) return;
    const { zoom, scale, place } = pinch;
    pinch = null;
    if (flow.width && setSize(settings.readingSize * scale)) return; // scaled until then
    preview.style.transform = preview.style.transformOrigin = "";
    if (Math.abs(scale - 1) < 0.02) return;
    const room = scroller.clientWidth;
    const width = (BASE * zoom * scale) / 100;
    // Near the page's width it snaps to it.
    fit = Math.abs(width - room) < room * 0.06 ? "page" : zoom * scale;
    preview.style.setProperty("--page-shift", "0px");
    scroller.classList.remove("fits-text");
    if (typeof fit === "number") workspace.setZoom(fit);
    else apply();
    backTo(place);
    workspace.saveProjectState();
  }
  scroller.addEventListener("touchend", endPinch);
  scroller.addEventListener("touchcancel", endPinch);

  /* ----- Taps ----- */

  let chip = null;
  let lastTap = { at: 0, x: 0, y: 0 };

  function hideChip() {
    chip?.remove();
    chip = null;
  }
  scroller.addEventListener("scroll", hideChip, { passive: true });

  function isDoubleTap(e) {
    const near = Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
    const double = near && e.timeStamp - lastTap.at < 320;
    lastTap = { at: double ? 0 : e.timeStamp, x: e.clientX, y: e.clientY };
    return double;
  }
  // Before what a tap on the page does otherwise.
  preview.addEventListener(
    "click",
    (e) => {
      if (lens || flow.width || !isDoubleTap(e)) return;
      e.stopImmediatePropagation();
      hideChip();
      haptic();
      const box = scroller.getBoundingClientRect();
      const place = placeAt(e.clientX - box.left, e.clientY - box.top);
      fit = fit === "text" ? "page" : "text";
      apply();
      backTo(place);
      if (fit === "text") scroller.scrollLeft = 0;
      workspace.saveProjectState();
    },
    true,
  );

  /** A tap on some text of the page: `jump` goes to it in the editor. */
  function tapped(e, jump) {
    hideChip();
    if (workspace.viewMode !== "preview") return void jump();
    const tap = lastTap.at;
    // Unless it was the first of two.
    setTimeout(() => {
      if (lastTap.at !== tap || workspace.viewMode !== "preview") return;
      const box = pane.getBoundingClientRect();
      chip = h(
        "button",
        {
          type: "button",
          class: "edit-chip",
          on: {
            async click() {
              hideChip();
              haptic();
              workspace.setViewMode("editor");
              await jump();
              workspace.view.focus();
              window.galley.phone.keyboard(true);
            },
          },
        },
        icon("pen"),
        "Edit here",
      );
      pane.append(chip);
      const { offsetWidth: w, offsetHeight: high } = chip;
      const x = Math.max(8, Math.min(box.width - w - 8, e.clientX - box.left - w / 2));
      const above = e.clientY - box.top - high - 18;
      chip.style.left = `${x}px`;
      chip.style.top = `${above > 8 ? above : e.clientY - box.top + 24}px`;
      setTimeout(hideChip, 4000);
    }, 260);
  }

  /* ----- Where in the document ----- */

  const pill = h("div", { class: "page-pill", hidden: true, "aria-hidden": "true" });
  pane.append(pill);
  let pillTimer = null;
  let dragging = false;
  let last = 0;

  function showPill() {
    const pages = preview.children.length;
    const range = scroller.scrollHeight - scroller.clientHeight;
    if (pages < 2 || range <= 0 || lens) return void (pill.hidden = true);
    const middle = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
    let page = pages;
    for (let i = 0; i < pages; i++) {
      if (preview.children[i].getBoundingClientRect().bottom >= middle) {
        page = i + 1;
        break;
      }
    }
    pill.hidden = false;
    pill.textContent = flow.width
      ? `${Math.round((scroller.scrollTop / range) * 100)} %`
      : `${page} / ${pages}`;
    if (dragging && page !== last) haptic("move");
    last = page;
    const track = scroller.clientHeight - pill.offsetHeight - 24;
    pill.style.transform = `translateY(${12 + (scroller.scrollTop / range) * track}px)`;
    clearTimeout(pillTimer);
    if (!dragging) pillTimer = setTimeout(() => (pill.hidden = true), 1400);
  }
  let queued = false;
  scroller.addEventListener(
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => ((queued = false), showPill()));
    },
    { passive: true },
  );
  // Dragging it goes through the document fast.
  pill.addEventListener("pointerdown", (e) => {
    dragging = true;
    pill.setPointerCapture(e.pointerId);
    pill.classList.add("is-held");
    haptic("hold");
    const box = scroller.getBoundingClientRect();
    const grip = e.clientY - pill.getBoundingClientRect().top;
    const move = (event) => {
      const track = scroller.clientHeight - pill.offsetHeight - 24;
      const at = (event.clientY - box.top - grip - 12) / track;
      scroller.scrollTop =
        Math.max(0, Math.min(1, at)) * (scroller.scrollHeight - scroller.clientHeight);
    };
    const end = () => {
      dragging = false;
      pill.classList.remove("is-held");
      pill.removeEventListener("pointermove", move);
      showPill();
    };
    pill.addEventListener("pointermove", move);
    pill.addEventListener("pointerup", end, { once: true });
    pill.addEventListener("pointercancel", end, { once: true });
  });

  return {
    button,
    flow,
    apply,
    tapped,
    hideChip,
    get fit() {
      return fit;
    },
    set fit(value) {
      fit = value === "page" || typeof value === "number" ? value : "text";
      ink = null;
      flow.reset();
      apply();
    },
    /**
     * Brings a place on the page into the lens: its line in the middle, and as much
     * of it as there's room for before the cursor. Whether that's what is showing.
     */
    reveal({ top, bottom, x }) {
      if (!lens) return false;
      document.body.classList.add("lens-found");
      const { clientHeight: height, clientWidth: width } = scroller;
      const off = (top + bottom) / 2 - height / 2;
      if (Math.abs(off) > 6) scroller.scrollBy({ top: off, behavior: "instant" });
      const start = ink ? ink.left * workspace.zoom * (BASE / 100) - GUTTER : 0;
      const at = x + scroller.scrollLeft;
      scroller.scrollLeft = at - start < width * 0.75 ? start : at - width * 0.7;
      return true;
    },
    /** The strip under the text that shows just the line being written, large. */
    setLens(on) {
      if (lens === on) return;
      lens = on;
      document.body.classList.remove("lens-found");
      apply();
    },
  };
}
