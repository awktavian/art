export function mulberry32(seed) {
  let s = seed | 0;
  return function() {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dailySeed() {
  const d = new Date();
  const str = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function puzzleNumber(date = new Date()) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const epochUtc = Date.UTC(2025, 0, 1);
  const dayUtc = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.floor((dayUtc - epochUtc) / 86400000);
}

export function dateString() {
  return new Date().toISOString().slice(0, 10);
}

export class Rng {
  constructor(seed) { this._next = mulberry32(seed); }
  random()          { return this._next(); }
  int(min, max)     {
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return Number.isFinite(min) ? Math.floor(min) : 0;
    return min + Math.floor(this._next() * (max - min));
  }
  float(min, max)   { return min + this._next() * (max - min); }
  chance(p)         { return this._next() < p; }
  pick(arr)         { return Array.isArray(arr) && arr.length > 0 ? arr[Math.floor(this._next() * arr.length)] : undefined; }
  shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this._next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  weightedPick(arr, weights) {
    if (!Array.isArray(arr) || arr.length === 0) return undefined;
    const len = Math.min(arr.length, Array.isArray(weights) ? weights.length : 0);
    if (len === 0) return this.pick(arr);
    let total = 0;
    const safeWeights = new Array(len);
    for (let i = 0; i < len; i++) {
      const w = Number(weights[i]);
      const sw = Number.isFinite(w) && w > 0 ? w : 0;
      safeWeights[i] = sw;
      total += sw;
    }
    if (!(total > 0)) return this.pick(arr);
    let r = this._next() * total;
    for (let i = 0; i < len; i++) {
      if (safeWeights[i] <= 0) continue;
      r -= safeWeights[i];
      if (r <= 0) return arr[i];
    }
    for (let i = len - 1; i >= 0; i--) {
      if (safeWeights[i] > 0) return arr[i];
    }
    return arr[len - 1];
  }
}
