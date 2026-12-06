/**
 * Patent-portfolio achievement toast: DOM-event detail reaching innerHTML.
 *
 * The `artwork-microdelight` CustomEvent carries { type, patentId, name,
 * colony } in `e.detail` — a DOM channel any script running on the page
 * (third-party embed, extension, or a compromised dependency) can
 * dispatch. The main.js listener built the toast with
 *   toast.innerHTML = `...${name || patentId || 'Unlocked'}...`
 * so a hostile detail such as
 *   { name: '<img src=x onerror=alert(1)>', patentId: 'P1-001' }
 * executed as HTML in the visitor's page. `type` and `colony` were
 * already allowlisted (label ternary, COLONY_HEX lookup); `name` and
 * `patentId` were interpolated raw.
 *
 * The toast is now built in patent-portfolio/lib/achievement-toast.js
 * with textContent for every event-derived string, so hostile markup
 * renders as inert text. Well-formed names render unchanged (no
 * over-refusal), pinned below; the accent color and label stay on
 * their existing allowlists.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAchievementToast, resolveToastAccent, resolveToastLabel } from "../../patent-portfolio/lib/achievement-toast.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function makeEl(tag) {
  return {
    tag,
    className: "",
    textContent: "",
    innerHTML: "",
    style: {},
    children: [],
    parentNode: null,
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      child.parentNode = null;
      return child;
    },
  };
}

function makeDocument() {
  return { createElement: (tag) => makeEl(tag) };
}

test("hostile microdelight name is rendered as inert text, never as HTML", () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const toast = createAchievementToast(makeDocument(), {
    type: "achievement",
    patentId: "P1-001",
    name: hostile,
    colony: "spark",
  });
  assert.equal(toast.className, "achievement-toast");
  // No element in the toast tree ever sees the hostile string via innerHTML.
  const stack = [toast];
  const allText = [];
  while (stack.length) {
    const el = stack.pop();
    assert.ok(!String(el.innerHTML).includes(hostile), "hostile name reached innerHTML");
    assert.ok(!String(el.innerHTML).includes("<img"), "markup reached innerHTML");
    if (el.textContent) allText.push(el.textContent);
    stack.push(...el.children);
  }
  // ...and the hostile string is present verbatim as *text* (shown, not run).
  assert.ok(allText.includes(hostile), "hostile name should appear as inert textContent");
});

test("hostile patentId fallback is also inert text", () => {
  const hostile = '<svg onload=alert(2)>';
  const toast = createAchievementToast(makeDocument(), {
    type: "achievement",
    patentId: hostile,
    name: "",
    colony: "spark",
  });
  const stack = [toast];
  const allText = [];
  while (stack.length) {
    const el = stack.pop();
    assert.ok(!String(el.innerHTML).includes(hostile), "hostile patentId reached innerHTML");
    if (el.textContent) allText.push(el.textContent);
    stack.push(...el.children);
  }
  assert.ok(allText.includes(hostile), "hostile patentId should appear as inert textContent");
});

test("well-formed microdelight renders unchanged (no over-refusal)", () => {
  const toast = createAchievementToast(makeDocument(), {
    type: "achievement",
    patentId: "P1-003",
    name: "E8 Lattice Semantic Routing",
    colony: "crystal",
  });
  const texts = toast.children.map((c) => c.textContent);
  assert.deepEqual(texts, ["Achievement", "E8 Lattice Semantic Routing"]);
  assert.match(toast.children[0].style.cssText, /#67D4E4/);
});

test("label and accent stay allowlisted against hostile type/colony", () => {
  assert.equal(resolveToastLabel("achievement"), "Achievement");
  assert.equal(resolveToastLabel("easter-egg"), "Discovery");
  assert.equal(resolveToastLabel('"><script>alert(3)</script>'), "Milestone");
  assert.equal(resolveToastLabel(undefined), "Milestone");
  assert.equal(resolveToastAccent("forge"), "#D4AF37");
  assert.equal(resolveToastAccent('red" onmouseover="alert(4)'), "#67D4E4");
  assert.equal(resolveToastAccent(undefined), "#67D4E4");
});

test("missing detail falls back to 'Unlocked'", () => {
  const toast = createAchievementToast(makeDocument(), {});
  assert.deepEqual(toast.children.map((c) => c.textContent), ["Milestone", "Unlocked"]);
});

test("static leg: main.js no longer interpolates event detail into innerHTML", () => {
  const src = readFileSync(resolve(REPO, "patent-portfolio/main.js"), "utf8");
  assert.ok(!src.includes("${name || patentId"), "raw event detail still interpolated into a template");
  assert.ok(!/toast\.innerHTML/.test(src), "toast is still built via innerHTML");
  assert.match(src, /createAchievementToast/, "main.js must route the toast through createAchievementToast");
});

test("static leg: microdelight dispatchers still dispatch (behavior preserved)", () => {
  const e8 = readFileSync(resolve(REPO, "patent-portfolio/artworks/p1-e8-lattice.js"), "utf8");
  assert.match(e8, /CustomEvent\('artwork-microdelight'/);
});
