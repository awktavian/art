/**
 * jill/navy/script.js — hearts writes stay in the navy key; un-heart clears all.
 * Lane KGF-ART-RISK-a40a9d (KG-FEED-1120). Before: saveHeartedItem wrote the
 * UNION of every gallery's hearts into jill_navy_hearts, and removeHeartedItem
 * only rewrote that key, so an item hearted on another gallery could never be
 * un-hearted here and other galleries' hearts were cloned into navy.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../../jill/navy/script.js', import.meta.url), 'utf8');

async function boot(store) {
  const handlers = {};
  const el = () => ({
    style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(t, f) { handlers[t] = f; }, setAttribute() {}, querySelectorAll: () => [],
    set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h; }, textContent: '', animate: () => ({}), remove() {},
  });
  const content = el();
  const gallery = { products: [{ id: 'p1', category: 'pants', brand: 'B', name: 'N', price: 1,
    price_display: '$1', description: 'd', product_url: 'https://x.test/p1', local_image: 'p1.jpg' }] };
  const ctx = {
    console: { warn() {}, error() {}, log() {} },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    fetch: async () => ({ ok: true, json: async () => gallery }),
    window: {}, navigator: {}, location: {},
    document: {
      readyState: 'complete', addEventListener() {}, body: { style: {}, appendChild() {} },
      getElementById: id => (id === 'gallery-content' ? content : null),
      querySelector: () => null, querySelectorAll: () => [], createElement: el,
    },
  };
  vm.runInNewContext(SRC, ctx);
  await new Promise(r => setTimeout(r, 20));
  const button = { dataset: { productId: 'p1' }, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
  const click = () => handlers.click({ target: { closest: s => (s === '.heart-button' ? button : null) }, stopPropagation() {} });
  return { click };
}

test('hearting does not copy other galleries into the navy key', async () => {
  const store = { jill_evening_hearts: '["e1"]' };
  const { click } = await boot(store);
  click();
  assert.deepEqual(JSON.parse(store.jill_navy_hearts), ['p1']);
  assert.equal(store.jill_evening_hearts, '["e1"]');
});

test('un-hearting clears the id from every gallery key', async () => {
  const store = { jill_evening_hearts: '["p1","e1"]' };
  const { click } = await boot(store);
  click(); // p1 is hearted via the evening key -> this toggles it off
  assert.deepEqual(JSON.parse(store.jill_evening_hearts), ['e1']);
});
