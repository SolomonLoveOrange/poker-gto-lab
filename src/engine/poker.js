// Poker basics shared by every tool: cards, hand evaluation, hand classes and ranges.
// Card = rank*4 + suit. Ranks 0..12 = 2..A, suits 0..3 = c d h s.

export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';

export function parseCard(s) {
  const r = RANKS.indexOf(s[0].toUpperCase()), u = SUITS.indexOf(s[1].toLowerCase());
  if (r < 0 || u < 0) throw new Error('Bad card: ' + s);
  return r * 4 + u;
}
export const cardStr = c => RANKS[c >> 2] + SUITS[c & 3];

export function parseCards(str) {
  const t = str.replace(/[\s,\[\]]+/g, '');
  if (t.length % 2) throw new Error('Cards must be like "Ks7d2c"');
  const out = [];
  for (let i = 0; i < t.length; i += 2) out.push(parseCard(t.slice(i, i + 2)));
  if (new Set(out).size !== out.length) throw new Error('A card appears twice');
  return out;
}

// ---------- 7-card (or 5/6-card) evaluator: bigger number = better hand ----------
function straightTop(m) {
  for (let top = 12; top >= 4; top--) if (((m >> (top - 4)) & 0x1f) === 0x1f) return top + 1;
  return (m & 0x100f) === 0x100f ? 4 : 0;
}
function topN(m, n) {
  let v = 0, k = 0;
  for (let r = 12; r >= 0 && k < n; r--) if ((m >> r) & 1) { v = v * 16 + r; k++; }
  while (k < 5) { v *= 16; k++; }
  return v;
}
export const CATEGORY = ['High card', 'Pair', 'Two pair', 'Trips', 'Straight', 'Flush', 'Full house', 'Quads', 'Straight flush'];

export function evalHand(cards) {
  const sm = [0, 0, 0, 0], cnt = new Array(13).fill(0);
  let all = 0;
  for (const c of cards) { const r = c >> 2; sm[c & 3] |= 1 << r; cnt[r]++; all |= 1 << r; }
  const B = 1 << 20;
  for (let s = 0; s < 4; s++) {
    if (popcount(sm[s]) >= 5) {
      const sf = straightTop(sm[s]);
      return sf ? 8 * B + (sf - 1) * 65536 : 5 * B + topN(sm[s], 5);
    }
  }
  let q = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1;
  for (let r = 12; r >= 0; r--) {
    if (cnt[r] === 4) q = r;
    else if (cnt[r] === 3) { if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
    else if (cnt[r] === 2) { if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; }
  }
  if (q >= 0) return 7 * B + q * 65536 + Math.floor(topN(all & ~(1 << q), 1) / 16);
  if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return 6 * B + t1 * 65536 + Math.max(t2, p1) * 4096;
  const st = straightTop(all);
  if (st) return 4 * B + (st - 1) * 65536;
  if (t1 >= 0) return 3 * B + t1 * 65536 + Math.floor(topN(all & ~(1 << t1), 2) / 256);
  if (p1 >= 0 && p2 >= 0) return 2 * B + p1 * 65536 + p2 * 4096 + Math.floor(topN(all & ~(1 << p1) & ~(1 << p2), 1) / 256);
  if (p1 >= 0) return 1 * B + p1 * 65536 + Math.floor(topN(all & ~(1 << p1), 3) / 16);
  return topN(all, 5);
}
function popcount(x) { let n = 0; while (x) { x &= x - 1; n++; } return n; }
export const categoryOf = v => Math.floor(v / (1 << 20));

// ---------- 1326 combos ----------
export const COMBOS = [];            // [c1, c2] with c1 > c2
export const COMBO_INDEX = new Int16Array(52 * 52).fill(-1);
for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) {
  COMBO_INDEX[a * 52 + b] = COMBO_INDEX[b * 52 + a] = COMBOS.length;
  COMBOS.push([a, b]);
}
export const comboStr = i => { const [a, b] = COMBOS[i]; return cardStr(a) + cardStr(b); };

// ---------- 169 hand classes on the usual 13x13 grid (row/col 0 = Ace) ----------
// row == col pair, row < col suited (upper right), row > col offsuit.
export function classOf(c1, c2) {
  const r1 = c1 >> 2, r2 = c2 >> 2, hi = Math.max(r1, r2), lo = Math.min(r1, r2);
  if (hi === lo) return (12 - hi) * 14;
  return (c1 & 3) === (c2 & 3) ? (12 - hi) * 13 + (12 - lo) : (12 - lo) * 13 + (12 - hi);
}
export function className(id) {
  const r = Math.floor(id / 13), c = id % 13;
  const hi = RANKS[12 - Math.min(r, c)], lo = RANKS[12 - Math.max(r, c)];
  return r === c ? hi + lo : hi + lo + (r < c ? 's' : 'o');
}
export const CLASS_NAMES = Array.from({ length: 169 }, (_, i) => className(i));
export const CLASS_OF_COMBO = Int16Array.from(COMBOS, ([a, b]) => classOf(a, b));
export const CLASS_COMBOS = Array.from({ length: 169 }, () => []);
COMBOS.forEach((_, i) => CLASS_COMBOS[CLASS_OF_COMBO[i]].push(i));
export const CLASS_SIZE = CLASS_COMBOS.map(l => l.length);
export function classIdByName(n) { return CLASS_NAMES.indexOf(n); }

// ---------- Ranges: Float64Array(1326) of weights 0..1 ----------
const rk = ch => RANKS.indexOf(ch.toUpperCase());
function classesFromToken(tok) {
  // returns list of [classId] for tokens like AA, AKs, AKo, AK, 22+, A2s+, KTo+, 99-66, A5s-A2s
  const T = tok.trim();
  let m;
  if ((m = T.match(/^([2-9TJQKA])\1\+$/i))) { const r = rk(m[1]); return range(r, 12).map(x => pairId(x)); }
  if ((m = T.match(/^([2-9TJQKA])\1-([2-9TJQKA])\2$/i))) { const a = rk(m[1]), b = rk(m[2]); return range(Math.min(a, b), Math.max(a, b)).map(pairId); }
  if ((m = T.match(/^([2-9TJQKA])\1$/i))) return [pairId(rk(m[1]))];
  if ((m = T.match(/^([2-9TJQKA])([2-9TJQKA])([so]?)\+$/i))) {
    const h = rk(m[1]), l = rk(m[2]);
    if (l >= h) throw new Error('Bad token: ' + tok);
    return range(l, h - 1).flatMap(k => kinds(h, k, m[3]));
  }
  if ((m = T.match(/^([2-9TJQKA])([2-9TJQKA])([so]?)-([2-9TJQKA])([2-9TJQKA])([so]?)$/i))) {
    const h = rk(m[1]), a = rk(m[2]), b = rk(m[5]);
    if (rk(m[4]) !== h) throw new Error('Bad range: ' + tok);
    return range(Math.min(a, b), Math.max(a, b)).flatMap(k => kinds(h, k, m[3] || m[6]));
  }
  if ((m = T.match(/^([2-9TJQKA])([2-9TJQKA])([so]?)$/i))) {
    let h = rk(m[1]), l = rk(m[2]);
    if (h < l) [h, l] = [l, h];
    if (h === l) throw new Error('Bad token: ' + tok);
    return kinds(h, l, m[3]);
  }
  return null;
}
function range(a, b) { const o = []; for (let i = a; i <= b; i++) o.push(i); return o; }
function pairId(r) { return (12 - r) * 14; }
function kinds(h, l, so) {
  const s = (12 - h) * 13 + (12 - l), o = (12 - l) * 13 + (12 - h);
  so = (so || '').toLowerCase();
  return so === 's' ? [s] : so === 'o' ? [o] : [s, o];
}

export function parseRange(text) {
  const w = new Float64Array(1326);
  const toks = text.split(/[,\s]+/).filter(Boolean);
  for (const raw of toks) {
    let [tok, wt] = raw.split(':');
    let weight = wt === undefined ? 1 : parseFloat(wt);
    if (!(weight >= 0 && weight <= 1)) throw new Error('Bad weight in ' + raw);
    // specific combo like AsKs
    if (/^[2-9TJQKA][cdhs][2-9TJQKA][cdhs]$/i.test(tok)) {
      const a = parseCard(tok.slice(0, 2)), b = parseCard(tok.slice(2));
      if (a === b) throw new Error('Bad combo ' + tok);
      w[COMBO_INDEX[a * 52 + b]] = weight; continue;
    }
    const ids = classesFromToken(tok);
    if (!ids) throw new Error('Could not read "' + tok + '"');
    for (const id of ids) for (const ci of CLASS_COMBOS[id]) w[ci] = weight;
  }
  return w;
}

export function classWeights(w) {           // average weight per class
  return Float64Array.from(CLASS_COMBOS, l => l.reduce((s, i) => s + w[i], 0) / l.length);
}
export const comboWeights = cw => Float64Array.from(CLASS_OF_COMBO, id => cw[id]);   // and back: every suit gets the weight of its class
export function rangeCombos(w) { let s = 0; for (const x of w) s += x; return s; }

// Compact text for a range, e.g. "TT+, A2s+, KTo+, 76s:0.5". w: the weights of the 169 classes or of the 1326 combos.
// A hand whose suits have different weights is written suit by suit, e.g. "AhQh".
export function rangeToText(w) {
  const out = [], single = [], round = x => +x.toFixed(3);
  const cw = w.length === 169 ? w : CLASS_COMBOS.map(l => { const x = round(w[l[0]]); if (l.every(i => round(w[i]) === x)) return x; single.push(...l.filter(i => round(w[i]) > 0)); return 0; });
  const fmt = (t, x) => (Math.abs(x - 1) < 1e-6 ? t : t + ':' + (+x.toFixed(3)));
  const W = id => round(cw[id]);
  // pairs
  runs(range(0, 12).reverse(), r => W(pairId(r))).forEach(([a, b, x]) => {
    const A = RANKS[a] + RANKS[a], Bn = RANKS[b] + RANKS[b];
    out.push(fmt(a === 12 && b < 12 ? Bn + '+' : a === b ? A : A + '-' + Bn, x));
  });
  for (const so of ['s', 'o']) for (let h = 12; h >= 1; h--) {
    const ks = range(0, h - 1).reverse();
    runs(ks, l => W(kinds(h, l, so)[0])).forEach(([a, b, x]) => {
      const H = RANKS[h];
      out.push(fmt(a === h - 1 && b < a ? H + RANKS[b] + so + '+' : a === b ? H + RANKS[a] + so : H + RANKS[a] + so + '-' + H + RANKS[b] + so, x));
    });
  }
  for (const i of single) out.push(fmt(comboStr(i), w[i]));
  return out.join(', ');
}
function runs(keys, wf) {
  const res = []; let cur = null;
  for (const k of keys) {
    const x = wf(k);
    if (x > 0 && cur && cur[2] === x) cur[1] = k;
    else { if (cur) res.push(cur); cur = x > 0 ? [k, k, x] : null; }
  }
  if (cur) res.push(cur);
  return res;
}

// Remove combos that use board / dead cards
export function removeDead(w, dead) {
  const out = Float64Array.from(w);
  for (let i = 0; i < 1326; i++) { const [a, b] = COMBOS[i]; if (dead.includes(a) || dead.includes(b)) out[i] = 0; }
  return out;
}
