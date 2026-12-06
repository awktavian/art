/**
 * Service-worker cache-adoption door (ART-H21, the class ART-H20 named next).
 *
 * Census of the *sw*.js family (every tracked service worker in the repo):
 *   figma/sw.js      — fetch door present (GET + origin prefix + status 200);
 *                      message door exact-equality (pinned by ART-H20). SAFE.
 *   weather/sw.js    — message path cured in ART-H20; the FETCH channel was not
 *                      audited: `url.hostname.includes('cdn'|'fonts'|'gstatic')`
 *                      let any attacker hostname CONTAINING those substrings
 *                      (cdn.evil.test) into the cache-first path, and the
 *                      catch-all staleWhileRevalidate adopted every other
 *                      cross-origin ok response into weather-dynamic-*. CURED:
 *                      exact-host allowlists, catch-all same-origin only.
 *   robo-skip/sw.js  — NO DOOR AT ALL: network-first wrapped every request,
 *                      any method, any origin, any status, any response type
 *                      cloned into roboskip-* before returning. Error pages and
 *                      opaque cross-origin bodies became the offline answer.
 *                      CURED: first-party GET door, ok+basic adoption.
 *   orb/sw.js        — response.ok gate but no origin/method door: any CORS
 *                      cross-origin ok body joined kagami-orb-*. CURED at door.
 *   rogue/sw.js      — same class (cache-first, ok gate, no origin/method
 *                      door): shattered-mirror-* could hold foreign bodies.
 *                      CURED at door.
 *   exhale/sw.js     — already the house style: GET-only, origin-or-fonts
 *                      allowlist, status/type checks before any put. Pinned.
 *   gemcraft-daily/sw.js, weekend-metamorphosis/sw.js — install-time addAll of
 *                      a fixed first-party list, NO runtime put. Pinned.
 *
 * Cure shape is the ART-H20 precedent: first-party correlation before state
 * adoption, validation at the door (method, origin, ok, response type), and a
 * cache-version bump on every cured worker so entries already poisoned by the
 * un-doored version are purged by the activate sweep.
 *
 * Harness: each sw.js is executed in a node:vm context with mock self/caches/
 * fetch (same technique as art-event-channel-hardening.test.mjs), then real
 * fetch events are fired at the registered handler — hostile legs were RED
 * against 3e17827 before the door existed.
 *
 * ART-H22 extends the harness with the PUSH channel (the sibling server-payload
 * adoption surface named in H21's recommendation): weather/sw.js parsed
 * event.data.json() with no schema/type/length door and passed the payload-derived
 * url straight to clients.openWindow on click. A notification is state the
 * activate sweep cannot purge — legacy poisoned notification.data must be
 * re-validated at the click sink — so this fence carries both doors.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ORIGIN = "https://art.test";

// ---------------------------------------------------------------- harness

function discoverSwFiles() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === ".git") continue;
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (entry === "sw.js") found.push(relative(REPO, p));
    }
  };
  walk(REPO);
  return found.sort();
}

function makeRequest(url, { method = "GET", mode = "cors" } = {}) {
  return { url, method, mode };
}

function makeResponse({ status = 200, type = "basic" } = {}) {
  return {
    status,
    type,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    clone() {
      return this;
    },
  };
}

/**
 * Load a service worker script into a vm with mock SW globals.
 * Returns:
 *   puts       — adopted entries [{ cache, url }]
 *   responded  — request the handler called respondWith() for
 *   fire(type, event) — dispatch an event to the registered listeners
 *   fetchImpl  — assign the programmed network behaviour per test
 *   matchTable — Map url→response; caches.match reads it
 */
function loadSw(relPath) {
  const src = readFileSync(resolve(REPO, relPath), "utf8");
  const listeners = {};
  const puts = [];
  const addAlls = [];
  const deleted = [];
  const matchTable = new Map();
  let responded = null;

  const fakeCache = (name) => ({
    put: async (req) => {
      puts.push({ cache: name, url: req.url });
      matchTable.set(req.url, makeResponse({ status: 200 }));
    },
    addAll: async (urls) => {
      addAlls.push({ cache: name, urls });
    },
    match: async (req) => matchTable.get(typeof req === "string" ? req : req.url),
  });

  const cachesMock = {
    open: async (name) => fakeCache(name),
    match: async (req) => matchTable.get(typeof req === "string" ? req : req.url),
    keys: async () => [CURRENT_CACHE_FOR(relPath)].filter(Boolean),
    delete: async (name) => {
      deleted.push(name);
      return true;
    },
  };

  const notifications = [];
  const opened = [];

  const selfObj = {
    addEventListener: (type, fn) => {
      (listeners[type] ||= []).push(fn);
    },
    location: { origin: ORIGIN, href: ORIGIN + "/" },
    skipWaiting: async () => {},
    registration: {
      scope: ORIGIN + "/",
      showNotification: async (title, options) => {
        notifications.push({ title, options });
      },
    },
    clients: {
      claim: async () => {},
      matchAll: async () => [],
      openWindow: async (url) => {
        opened.push(url);
        return null;
      },
    },
  };

  let fetchImpl = async () => makeResponse();
  const fetchMock = (req) => fetchImpl(req);

  const context = vm.createContext({
    self: selfObj,
    // SW code calls bare caches/fetch/URL/console/location/clients; bind them as globals.
    location: selfObj.location,
    caches: cachesMock,
    clients: selfObj.clients,
    fetch: fetchMock,
    URL,
    Headers,
    Response,
    Promise,
    Set,
    Map,
    console: { log() {}, error() {}, warn() {} },
    setTimeout,
    clearTimeout,
  });
  context.globalThis = context;
  vm.runInContext(src, context, { filename: relPath });

  const fire = async (type, event) => {
    responded = null;
    event.waitUntil = (p) => {
      (event.__wait ||= []).push(p);
    };
    event.respondWith = (p) => {
      responded = p;
    };
    for (const fn of listeners[type] || []) fn(event);
    if (event.__wait) await Promise.all(event.__wait);
    const result = responded ? await responded : undefined;
    return { responded: responded !== null, result };
  };

  return {
    src,
    puts,
    addAlls,
    deleted,
    matchTable,
    notifications,
    opened,
    fire,
    set fetchImpl(fn) {
      fetchImpl = fn;
    },
    has(type) {
      return (listeners[type] || []).length > 0;
    },
  };
}

// Cache-name prefixes per file, for the activate-keys mock.
function CURRENT_CACHE_FOR(relPath) {
  return {
    "robo-skip/sw.js": "roboskip-current",
    "orb/sw.js": "kagami-orb-current",
    "rogue/sw.js": "shattered-mirror-current",
    "exhale/sw.js": "exhale-current",
    "figma/sw.js": "design-intelligence-current",
    "weather/sw.js": "weather-static-current",
  }[relPath];
}

// ---------------------------------------------------------------- robo-skip

test("robo-skip/sw.js: cross-origin ok response is NOT adopted (red before the door)", async () => {
  const sw = loadSw("robo-skip/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const { puts } = await fireFetch(sw, makeRequest("https://cdn.evil.test/payload.js"));
  assert.equal(puts.length, 0, `robo-skip SW adopted ${JSON.stringify(puts)} from a foreign origin`);
});

test("robo-skip/sw.js: error-status same-origin response is NOT adopted (red before the door)", async () => {
  const sw = loadSw("robo-skip/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 404 });
  const { puts } = await fireFetch(sw, makeRequest(ORIGIN + "/art/robo-skip/missing.js"));
  assert.equal(puts.length, 0, "a 404 body became the persistent offline answer");
});

test("robo-skip/sw.js: POST is not intercepted and not adopted (red before the door)", async () => {
  const sw = loadSw("robo-skip/sw.js");
  sw.fetchImpl = async () => makeResponse();
  const { responded, puts } = await fireFetch(sw, makeRequest(ORIGIN + "/api", { method: "POST" }));
  assert.equal(responded, false, "SW respondWith'd a POST");
  assert.equal(puts.length, 0, "a POST response entered the offline cache");
});

test("robo-skip/sw.js: first-party GET 200 still adopted and served (pin)", async () => {
  const sw = loadSw("robo-skip/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "basic" });
  const { responded, result, puts } = await fireFetch(sw, makeRequest(ORIGIN + "/art/robo-skip/main.js"));
  assert.equal(responded, true, "offline support for first-party GETs must survive the door");
  assert.equal(result.status, 200);
  assert.deepEqual(puts.map((p) => p.url), [ORIGIN + "/art/robo-skip/main.js"]);
});

test("robo-skip/sw.js: offline first-party GET falls back to cache (pin)", async () => {
  const sw = loadSw("robo-skip/sw.js");
  sw.matchTable.set(ORIGIN + "/art/robo-skip/index.html", makeResponse());
  sw.fetchImpl = async () => {
    throw new TypeError("network down");
  };
  const { result } = await fireFetch(sw, makeRequest(ORIGIN + "/art/robo-skip/index.html"));
  assert.ok(result, "offline fallback must still serve the cached shell");
});

// ---------------------------------------------------------------- orb

test("orb/sw.js: cross-origin ok response is NOT adopted (red before the door)", async () => {
  const sw = loadSw("orb/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const { puts } = await fireFetch(sw, makeRequest("https://evil.test/track.js"));
  assert.equal(puts.length, 0, `orb SW adopted ${JSON.stringify(puts)} from a foreign origin`);
});

test("orb/sw.js: same-origin ok GET still adopted; jsdelivr stays untouched (pins)", async () => {
  const sw = loadSw("orb/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "basic" });
  const { puts } = await fireFetch(sw, makeRequest(ORIGIN + "/art/orb/index.html"));
  assert.equal(puts.length, 1, "first-party adoption must survive the door");
  const cdn = await fireFetch(sw, makeRequest("https://cdn.jsdelivr.net/npm/three/build/three.module.js"));
  assert.equal(cdn.responded, false, "jsdelivr was already skipped; the door must not intercept it");
  assert.equal(cdn.puts.length, 1, "the cdn request must not add an adoption");
});

// ---------------------------------------------------------------- rogue

test("rogue/sw.js: cross-origin ok response is NOT adopted (red before the door)", async () => {
  const sw = loadSw("rogue/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const { puts } = await fireFetch(sw, makeRequest("https://evil-cdn.test/lib.js"));
  assert.equal(puts.length, 0, `rogue SW adopted ${JSON.stringify(puts)} from a foreign origin`);
});

test("rogue/sw.js: same-origin ok GET is adopted and served; POST untouched (pins)", async () => {
  const sw = loadSw("rogue/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "basic" });
  const { responded, puts } = await fireFetch(sw, makeRequest(ORIGIN + "/art/rogue/index.html"));
  assert.equal(responded, true);
  assert.equal(puts.length, 1);
  const post = await fireFetch(sw, makeRequest(ORIGIN + "/art/rogue/save", { method: "POST" }));
  assert.equal(post.responded, false, "POST must not be intercepted");
});

// ---------------------------------------------------------------- weather

test("weather/sw.js: attacker hostname CONTAINING 'cdn' is NOT adopted (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const { puts } = await fireFetch(sw, makeRequest("https://cdn.evil.test/three.js"));
  assert.equal(puts.length, 0, "substring 'cdn' in the hostname bought a cache-first lane");
});

test("weather/sw.js: unlisted cross-origin ok response is NOT adopted by the catch-all (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const { puts } = await fireFetch(sw, makeRequest("https://analytics.evil.test/collect"));
  assert.equal(puts.length, 0, "the staleWhileRevalidate catch-all adopted a foreign body");
});

test("weather/sw.js: the real first-party surfaces keep working (pins)", async () => {
  const sw = loadSw("weather/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "basic" });
  for (const url of [
    "https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js",
    "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans",
    "https://fonts.gstatic.com/s/ibmplexsans/v1.woff2",
  ]) {
    const before = sw.puts.length;
    const { responded, puts } = await fireFetch(sw, makeRequest(url));
    assert.equal(responded, true, `${url} must stay intercepted`);
    assert.equal(puts.length - before, 1, `${url} must stay adoptable`);
  }
  const api = await fireFetch(sw, makeRequest("https://api.open-meteo.com/v1/forecast?latitude=1"));
  assert.equal(api.responded, true, "open-meteo keeps its network-first lane");
  const local = await fireFetch(sw, makeRequest(ORIGIN + "/art/weather/app.js"));
  assert.equal(local.responded, true, "same-origin keeps its offline lane");
});

// ------------------------------------------------- weather push channel (ART-H22)

function pushData(text) {
  return {
    text: () => text,
    json: () => JSON.parse(text),
  };
}

async function firePush(sw, text) {
  let threw = false;
  try {
    await sw.fire("push", { data: text === null ? null : pushData(text) });
  } catch {
    threw = true;
  }
  return { threw, notifications: sw.notifications };
}

async function fireClick(sw, data) {
  let threw = false;
  const notification = {
    data,
    __closed: false,
    close() {
      this.__closed = true;
    },
  };
  try {
    await sw.fire("notificationclick", { notification });
  } catch {
    threw = true;
  }
  return { threw, opened: sw.opened, closed: notification.__closed };
}

test("weather push: javascript:-scheme payload url never enters notification data (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { threw, notifications } = await firePush(
    sw,
    JSON.stringify({ title: "Storm", body: "b", url: "javascript:alert(1)" }),
  );
  assert.equal(threw, false);
  assert.equal(notifications.length, 1, "a well-formed notification must still show");
  const adopted = notifications[0].options.data.url;
  assert.match(adopted, /^https:/, `payload-derived url escaped the door: ${adopted}`);
  assert.equal(new URL(adopted).origin, ORIGIN);
});

test("weather push: cross-origin payload url falls back to the registration scope (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { notifications } = await firePush(sw, JSON.stringify({ url: "https://evil.test/phish" }));
  assert.equal(notifications.length, 1);
  assert.equal(
    new URL(notifications[0].options.data.url).origin,
    ORIGIN,
    "a push payload chose the deep-link origin",
  );
});

test("weather push: non-object payloads are dropped by the schema door (red before the door)", async () => {
  for (const payload of ["null", "42", '"hello"', "[1,2]"]) {
    const sw = loadSw("weather/sw.js");
    const { threw, notifications } = await firePush(sw, payload);
    assert.equal(threw, false, `push(${payload}) crashed the handler`);
    assert.equal(notifications.length, 0, `push(${payload}) surfaced a junk notification`);
  }
});

test("weather push: malformed JSON is dropped without crashing the handler (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { threw, notifications } = await firePush(sw, "}{ not json");
  assert.equal(threw, false, "event.data.json() threw outside any guard");
  assert.equal(notifications.length, 0);
});

test("weather push: oversized payload is rejected before parse (length door, red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { threw, notifications } = await firePush(
    sw,
    JSON.stringify({ title: "t".repeat(6000), body: "b", url: "./ok.html" }),
  );
  assert.equal(threw, false);
  assert.equal(notifications.length, 0, "an unbounded payload allocated a notification");
});

test("weather push: title and body are clamped to the notification envelope (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { notifications } = await firePush(
    sw,
    JSON.stringify({ title: "T".repeat(300), body: "B".repeat(900) }), // under the byte cap
  );
  assert.equal(notifications.length, 1);
  assert.ok(notifications[0].title.length <= 120, `title came through ${notifications[0].title.length} long`);
  assert.ok(
    notifications[0].options.body.length <= 500,
    `body came through ${notifications[0].options.body.length} long`,
  );
});

test("weather push: a well-formed first-party payload still shows and deep-links in scope (pin)", async () => {
  const sw = loadSw("weather/sw.js");
  const { threw, notifications } = await firePush(
    sw,
    JSON.stringify({ title: "Storm warning", body: "Rain expected", url: "./alert.html" }),
  );
  assert.equal(threw, false);
  assert.equal(notifications.length, 1, "weather alerts must survive the door");
  assert.equal(notifications[0].title, "Storm warning");
  assert.equal(notifications[0].options.body, "Rain expected");
  assert.equal(notifications[0].options.data.url, ORIGIN + "/alert.html");
});

test("weather push: absent payload never shows a notification (pin)", async () => {
  const sw = loadSw("weather/sw.js");
  const { threw, notifications } = await firePush(sw, null);
  assert.equal(threw, false);
  assert.equal(notifications.length, 0);
});

test("weather notificationclick: legacy poisoned payload url never reaches openWindow (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  // A notification shown by the pre-door worker still carries attacker-chosen
  // data.url — the activate sweep cannot purge notification state, so the
  // click sink must re-validate whatever it finds there.
  const { threw, opened, closed } = await fireClick(sw, { url: "javascript:alert(1)" });
  assert.equal(threw, false);
  assert.equal(closed, true, "the notification should still close");
  assert.equal(opened.length, 1);
  assert.match(opened[0], /^https:/, `openWindow received ${opened[0]}`);
  assert.equal(new URL(opened[0]).origin, ORIGIN);
});

test("weather notificationclick: legacy foreign-origin url falls back to scope (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { opened } = await fireClick(sw, { url: "https://evil.test/" });
  assert.equal(opened.length, 1);
  assert.equal(new URL(opened[0]).origin, ORIGIN, "a stale notification chose the window origin");
});

test("weather notificationclick: missing notification.data opens the scope without crashing (red before the door)", async () => {
  const sw = loadSw("weather/sw.js");
  const { threw, opened } = await fireClick(sw, undefined);
  assert.equal(threw, false, "data.url read crashed the click handler");
  assert.deepEqual(opened, [ORIGIN + "/"]);
});

test("weather notificationclick: first-party url still deep-links (pin)", async () => {
  const sw = loadSw("weather/sw.js");
  const { opened } = await fireClick(sw, { url: ORIGIN + "/alert.html" });
  assert.deepEqual(opened, [ORIGIN + "/alert.html"]);
});

// ---------------------------------------------------------------- safe exemplars

test("exhale/sw.js: the house door stays intact (GET + origin/font allowlist + ok/basic)", async () => {
  const sw = loadSw("exhale/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const foreign = await fireFetch(sw, makeRequest("https://evil.test/x.js"));
  assert.equal(foreign.responded, false);
  assert.equal(foreign.puts.length, 0);
  sw.fetchImpl = async () => makeResponse({ status: 500 });
  const err = await fireFetch(sw, makeRequest(ORIGIN + "/art/exhale/data/metrics.json"));
  assert.equal(err.puts.length, 0, "error bodies must not join the cache");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "basic" });
  const okLeg = await fireFetch(sw, makeRequest(ORIGIN + "/art/exhale/index.html"));
  assert.equal(okLeg.puts.length, 1);
});

test("figma/sw.js: the door ART-H20 census saw on messages also exists on fetch (pin)", async () => {
  const sw = loadSw("figma/sw.js");
  sw.fetchImpl = async () => makeResponse({ status: 200, type: "cors" });
  const foreign = await fireFetch(sw, makeRequest("https://evil.test/app.js"));
  assert.equal(foreign.responded, false);
  const post = await fireFetch(sw, makeRequest(ORIGIN + "/art/figma/api", { method: "POST" }));
  assert.equal(post.responded, false);
});

test("gemcraft-daily + weekend-metamorphosis: no runtime adoption exists (pin)", async () => {
  for (const rel of ["gemcraft-daily/sw.js", "weekend-metamorphosis/sw.js"]) {
    const sw = loadSw(rel);
    assert.ok(!/\.put\(/.test(sw.src), `${rel} gained a runtime cache.put — it needs a door`);
    sw.fetchImpl = async () => makeResponse({ status: 200, type: "basic" });
    const { puts } = await fireFetch(sw, makeRequest(ORIGIN + "/art/whatever.js"));
    assert.equal(puts.length, 0, `${rel} adopted a response it previously never cached`);
  }
});

// ---------------------------------------------------------------- standing fence

test("every tracked sw.js with a runtime put carries method, origin and status doors", () => {
  const files = discoverSwFiles();
  assert.ok(files.length >= 8, `census shrank to ${files.length} — expected the full sw.js family: ${files}`);
  for (const rel of files) {
    const src = readFileSync(resolve(REPO, rel), "utf8");
    if (!/\.put\(/.test(src)) continue;
    assert.match(src, /method\s*[!=]==\s*["']GET["']/, `${rel}: runtime adoption without a method door`);
    assert.match(
      src,
      /location\.origin|hasOwnProperty|STATIC_PATHS\.has|ALLOW|TRUSTED/,
      `${rel}: runtime adoption without a first-party correlation at the door`,
    );
    assert.match(src, /\.ok\b|status\s*[!=]==\s*200/, `${rel}: runtime adoption without a status door`);
  }
});

test("cured workers bumped their cache version so poisoned entries are purged", () => {
  const names = {
    "robo-skip/sw.js": /const CACHE_NAME = ['"]roboskip-v(\d+)['"]/,
    "orb/sw.js": /const CACHE_NAME = ['"]kagami-orb-v(\d+)['"]/,
    "rogue/sw.js": /const CACHE = ['"]shattered-mirror-v(\d+)['"]/,
  };
  const min = { "robo-skip/sw.js": 12, "orb/sw.js": 2, "rogue/sw.js": 2 };
  for (const [rel, re] of Object.entries(names)) {
    const src = readFileSync(resolve(REPO, rel), "utf8");
    const m = src.match(re);
    assert.ok(m, `${rel}: cache-name shape changed — fence cannot verify the purge`);
    assert.ok(Number(m[1]) >= min[rel], `${rel}: still ${m[0]} — pre-door poison was not purged`);
  }
  const weather = readFileSync(resolve(REPO, "weather/sw.js"), "utf8");
  assert.match(weather, /weather-static-v3/, "weather cache names must be bumped past the poisoned v2");
  assert.match(weather, /weather-dynamic-v3/);
});

test("no tracked sw.js parses push payload with the unguarded event.data.json() (standing ban, ART-H22)", () => {
  for (const rel of discoverSwFiles()) {
    const src = readFileSync(resolve(REPO, rel), "utf8");
    assert.ok(!src.includes("event.data.json()"), `${rel}: unguarded push-payload parse reintroduced`);
  }
});

test("every sw.js that calls openWindow doors the payload-derived url first (standing fence, ART-H22)", () => {
  for (const rel of discoverSwFiles()) {
    const src = readFileSync(resolve(REPO, rel), "utf8");
    if (!/openWindow\s*\(/.test(src)) continue;
    assert.ok(
      !/openWindow\(\s*(?:event\.)?notification\.data\.url\s*\)/.test(src),
      `${rel}: raw notification payload flows straight into openWindow`,
    );
    assert.match(src, /protocol/, `${rel}: openWindow without a scheme door`);
    assert.match(src, /origin/, `${rel}: openWindow without an origin correlation`);
  }
});

async function fireFetch(sw, request) {
  const out = await sw.fire("fetch", { request });
  return { ...out, puts: sw.puts };
}
