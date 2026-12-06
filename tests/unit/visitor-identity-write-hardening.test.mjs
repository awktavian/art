/**
 * VisitorIdentity write-path hardening — unsanitised input must never
 * reach the journey store.
 *
 * The journey-tracker write path was hardened in museum-write-hardening
 * (viewPatent / discoverSecret refuse non-string ids, _doSave sanitises
 * at the store boundary) and the settings-menu write path in
 * settings-menu-write-hardening. But the visitor-identity module — the
 * other museum journey store, fed by the very same patentId at
 * main.js (`journeyTracker.viewPatent(patentId)` /
 * `getVisitorIdentity().recordVisit(patentId)`) — still adopts whatever
 * it is told verbatim:
 *   - recordVisit accepts any truthy value as a patent id (a number,
 *     object, array or boolean lands in visitedPatents);
 *   - the constructor adopts `options.did` / `options.solidPodUrl`
 *     verbatim, so a non-string did later crashes downloadJourney
 *     (`this.did.replace is not a function`), and a null options object
 *     throws on construction;
 *   - setSolidPodUrl adopts any value verbatim;
 *   - getVisitedIds / exportJourneyAsRDF crash on a directly-polluted
 *     visitedPatents row (a null / non-object entry, or a non-string
 *     patentId) instead of skipping the hostile entry.
 * Measured against the real module before the fix (see findings).
 *
 * Each leg below drives the public methods (or a direct field
 * assignment, bypassing the method) and asserts the store stays clean
 * — or, for well-formed writes, still works.
 */
import assert from "node:assert/strict";
import test from "node:test";

// --- browser-global mocks for downloadJourney, installed before use -----
globalThis.document = {
  createElement: () => ({ click() {} }),
};
URL.createObjectURL = () => "blob:mock";
URL.revokeObjectURL = () => {};

const { VisitorIdentity } = await import(
  "../../patent-portfolio/lib/visitor-identity.js"
);

// ---------------------------------------------------------------------------
// recordVisit: public write method refuses non-string / empty ids
// ---------------------------------------------------------------------------

test("visitor-identity: recordVisit refuses non-string ids and they reach no store", () => {
  for (const hostile of [42, null, undefined, {}, ["P1-001"], true, ""]) {
    const v = new VisitorIdentity();
    v.recordVisit(hostile);
    assert.deepEqual(
      v.visitedPatents,
      [],
      `id ${JSON.stringify(hostile)} must not be adopted`,
    );
    assert.deepEqual(v.getVisitedIds(), []);
  }
});

test("visitor-identity: a well-formed recordVisit still applies (no over-refusal)", () => {
  const v = new VisitorIdentity();
  v.recordVisit("P1-001");
  assert.deepEqual(v.getVisitedIds(), ["P1-001"]);
  // Re-visiting the same patent updates its timestamp, not a duplicate.
  v.recordVisit("P1-001");
  assert.equal(v.visitedPatents.length, 1);
  v.recordVisit("P2-A1");
  assert.deepEqual(v.getVisitedIds(), ["P1-001", "P2-A1"]);
});

// ---------------------------------------------------------------------------
// Constructor: did / solidPodUrl are adopted only when well-formed
// ---------------------------------------------------------------------------

test("visitor-identity: constructor refuses a non-string did and mints an ephemeral one", () => {
  for (const hostile of [42, {}, ["did:x"], true, ""]) {
    const v = new VisitorIdentity({ did: hostile });
    assert.equal(typeof v.did, "string");
    assert.ok(
      v.did.startsWith("did:ephemeral:museum-"),
      `hostile did ${JSON.stringify(hostile)} must not be adopted`,
    );
    assert.doesNotThrow(() => v.downloadJourney());
  }
});

test("visitor-identity: constructor refuses a non-string solidPodUrl and null options", () => {
  for (const hostile of [42, {}, ["https://pod.example/"], true]) {
    const v = new VisitorIdentity({ solidPodUrl: hostile });
    assert.equal(v._solidPodUrl, null);
  }
  assert.doesNotThrow(() => new VisitorIdentity(null));
  assert.doesNotThrow(() => new VisitorIdentity("oops"));
  const v = new VisitorIdentity(null);
  assert.ok(v.did.startsWith("did:ephemeral:museum-"));
  assert.equal(v._solidPodUrl, null);
});

test("visitor-identity: well-formed constructor options still apply (no over-refusal)", () => {
  const v = new VisitorIdentity({
    did: "did:ephemeral:museum-good",
    solidPodUrl: "https://pod.example/visitor/",
  });
  assert.equal(v.did, "did:ephemeral:museum-good");
  assert.equal(v._solidPodUrl, "https://pod.example/visitor/");
});

// ---------------------------------------------------------------------------
// setSolidPodUrl: only a non-empty string (or an explicit clear) applies
// ---------------------------------------------------------------------------

test("visitor-identity: setSolidPodUrl refuses non-string values", () => {
  const v = new VisitorIdentity({ solidPodUrl: "https://pod.example/visitor/" });
  for (const hostile of [42, {}, ["https://evil.example/"], true, ""]) {
    v.setSolidPodUrl(hostile);
    assert.equal(
      v._solidPodUrl,
      "https://pod.example/visitor/",
      `url ${JSON.stringify(hostile)} must not be adopted`,
    );
  }
  v.setSolidPodUrl("https://pod.example/other/");
  assert.equal(v._solidPodUrl, "https://pod.example/other/");
});

// ---------------------------------------------------------------------------
// Read boundary: a directly-polluted store must not crash consumers
// ---------------------------------------------------------------------------

test("visitor-identity: getVisitedIds and exportJourneyAsRDF skip hostile rows", () => {
  const v = new VisitorIdentity();
  v.visitedPatents = [
    null,
    "P1-001",
    { patentId: 987654321, at: "2026-01-01T00:00:00.000Z" },
    { patentId: null, at: "2026-01-01T00:00:00.000Z" },
    { patentId: "P1-001", at: "2026-01-01T00:00:00.000Z" },
  ];
  assert.deepEqual(v.getVisitedIds(), ["P1-001"]);
  const ttl = v.exportJourneyAsRDF();
  assert.ok(ttl.includes("P1-001"));
  assert.ok(!ttl.includes("987654321"), "hostile numeric id must not be exported");
  assert.doesNotThrow(() => v.exportJourneyAsRDF("not-a-lookup"));
  assert.doesNotThrow(() => v.exportJourneyAsRDF(null));
  assert.doesNotThrow(() => v.exportJourneyAsRDF([null, 42, { id: "P1-001" }]));
});

test("visitor-identity: downloadJourney survives a directly-polluted did", () => {
  const v = new VisitorIdentity();
  v.did = 42;
  assert.doesNotThrow(() => v.downloadJourney());
  v.did = null;
  assert.doesNotThrow(() => v.downloadJourney());
});

test("visitor-identity: a well-formed journey still exports (no over-refusal)", () => {
  const v = new VisitorIdentity({ did: "did:ephemeral:museum-good" });
  v.recordVisit("P1-001");
  v.recordVisit("P2-A1");
  const ttl = v.exportJourneyAsRDF([
    { id: "P1-001", name: "Widget" },
    { id: "P2-A1", name: "Gadget" },
  ]);
  assert.ok(ttl.includes("did:ephemeral:museum-good"));
  assert.ok(ttl.includes("Visited: Widget (P1-001)"));
  assert.ok(ttl.includes("Visited: Gadget (P2-A1)"));
  assert.doesNotThrow(() => v.downloadJourney());
});
