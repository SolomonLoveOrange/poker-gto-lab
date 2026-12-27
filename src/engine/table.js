// Six-handed preflop table, 100 bb deep: who can do what, in order, until the betting ends.
// The ranges for every decision are solved in advance (tools/build_table.mjs) and stored in data/table6.bin.
// Rules that keep it small: nobody limps (calls 1 bb as the first one in) unless you say so, one raise size per step, after a 4-bet
// only all-in, and at most three players see a flop (an all-in can always be called). No DOM here.
import { rangeToText } from './poker.js';

export const SEATS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
export const POST = [2, 3, 4, 5, 0, 1];                                // order after the flop: higher acts later
export const STACK = 100, MAX_WAY = 3, LIMP = 1;
const BLINDS = [0, 0, 0, 0, 0.5, 1], N = 169, FULL = 200;              // stored in steps of half a percent
const half = x => Math.min(STACK, Math.round(x * 2) / 2);
const text = x => String(+x.toFixed(2)), limpers = s => s.c.filter((x, p) => p < 5 && x === LIMP).length; // limpers: only before the first raise

// Every decision (nodes) and every way the betting can end (ends), in a fixed order.
// first: the first seat that still has cards (0 = everyone). ver: for each player, a number that changes with every action they take.
// typed: { at, to } = only the part of a table that starts at its decision `at`, where that player raises to `to` bb instead of the
// usual size, or limps (LIMP). Everyone's answers to it have the usual sizes. at: a decision, or only its { player, level, raiser, bet, c, folded }.
export function buildTable({ first = 0, typed = null } = {}) {
  const nodes = [], ends = []; let versions = 6;
  const visit = (...args) => { const x = decide(...args); if (x.type === 'node') x.last = nodes.length; return x; }; // last: the first decision that no longer follows from this one
  const decide = (s, parent, own) => {
    const alive = [0, 1, 2, 3, 4, 5].filter(p => !s.folded[p]), pot = s.c.reduce((a, b) => a + b, 0);
    if (alive.length === 1 || s.actor < 0) {
      const e = { type: alive.length === 1 ? 'win' : s.bet >= STACK ? 'allin' : 'flop', level: s.level, alive, c: s.c, ver: s.ver, pot, parent };
      ends.push(e); return e;
    }
    const a = s.actor, n = { type: 'node', id: nodes.length, player: a, level: s.level, raiser: s.raiser, bet: s.bet, c: s.c, ver: s.ver, folded: s.folded, pot, parent, actions: [], children: [], vers: [], full: false };
    nodes.push(n);
    const add = (kind, label, change) => {
      const v = versions++, t = { ...s, c: s.c.slice(), folded: s.folded.slice(), ver: s.ver.slice() };
      t.ver[a] = v; change(t);
      if (t.level === 0) t.actor = a < 4 || (a === 4 && limpers(t)) ? a + 1 : -1; // nobody raised: the next seat may, and the big blind wins if everyone folds
      else { t.actor = -1; for (let k = 1; k < 6; k++) { const p = (a + k) % 6; if (p === t.raiser) break; if (!t.folded[p] && t.c[p] < t.bet) { t.actor = p; break; } } }
      n.actions.push({ kind, label }); n.vers.push(v); n.children.push(visit(t, n));
    };
    const inPot = alive.filter(p => s.c[p] === s.bet).length, call = label => add('call', label, t => { t.c[a] = s.bet; });
    if (s.level === 0 && a === 5) add('check', 'Check', () => {}); else add('fold', 'Fold', t => { t.folded[a] = true; });
    const raise = (to, label) => add(to >= STACK ? 'allin' : 'raise', to >= STACK ? 'All-in' : label, t => { t.bet = t.c[a] = to; t.level = to >= STACK ? 4 : s.level + 1; t.raiser = a; });
    if (own === LIMP) { call('Limp'); return n; }
    const k = s.level ? 0 : limpers(s);                                // over limpers, a raise is 1 bb bigger for each of them, and 1 bb more out of position
    if (s.level === 0 && !k) { const to = own ?? (a === 4 ? 3 : 2.5); raise(to, `Raise to ${text(to)}`); return n; }
    if (s.bet >= STACK || inPot < MAX_WAY) { if (s.c[a] < s.bet) call(`Call ${text(s.bet - s.c[a])}`); } else if (s.c[a] < s.bet) n.full = true; // the big blind can check after a limp
    if (k) { const to = own ?? 3 + k + +alive.some(p => p < 5 && s.c[p] === s.bet && POST[p] > POST[a]); raise(to, `Raise to ${text(to)}`); return n; }
    if (own) raise(own, `${s.level + 2}-bet to ${text(own)}`);
    else if (s.bet < STACK) {
      const later = POST[a] > POST[s.raiser], callers = inPot - 1;     // bigger when out of position, and one bet more for every caller
      const to = s.level === 1 ? half(s.bet * (later ? 3 : 4.5) + callers * s.bet) : s.level === 2 ? half(s.bet * (later ? 2.2 : 2.6) + callers * s.bet) : STACK;
      if (to < STACK * 0.6) raise(to, `${s.level + 2}-bet to ${text(to)}`);
      if (to >= STACK * 0.6 || s.level === 2) raise(STACK);
    }
    return n;
  };
  const ver = [0, 1, 2, 3, 4, 5], at = typed?.at;
  const root = at ? visit({ c: at.c, folded: at.folded, level: at.level, raiser: at.raiser, actor: at.player, bet: at.bet, ver }, at.parent || null, typed.to)
    : visit({ c: BLINDS, folded: SEATS.map((_, p) => p < first), level: 0, raiser: 5, actor: first, bet: 1, ver }, null);
  if (at) root.as = at;                                                // it stands in for that decision (see rangesAt)
  return { root, nodes, ends, versions };
}

// Can this player limp: call 1 bb as the first one in?
export const canLimp = n => n.level === 0 && n.player < 5 && !limpers(n);
// The smallest raise the rules allow, in bb: at least as much more as the last raise
export const leastRaise = n => (n.level ? Math.min(STACK, 2 * n.bet - Math.max(...n.c.filter(x => x < n.bet))) : 2);

// ---------------- the data file ----------------
// 4 bytes that identify the tree, then for every decision and every action except the last, one number per hand class.
export function treeKey(t) {
  let h = 2166136261;
  for (const n of t.nodes) for (const a of n.actions) for (const ch of `${n.player}${a.label};`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
// strategy(n): Float64Array of actions x 169
export function encodeTable(t, strategy) {
  const out = new Uint8Array(4 + t.nodes.reduce((s, n) => s + (n.actions.length - 1) * N, 0)), k = treeKey(t); let o = 4;
  for (let i = 0; i < 4; i++) out[i] = k >>> (8 * i);
  for (const n of t.nodes) {
    const s = strategy(n), nA = n.actions.length;
    for (let h = 0; h < N; h++) {                                      // round so that the actions still add up to 100%
      const x = Array.from({ length: nA }, (_, a) => s[a * N + h] * FULL), r = x.map(Math.floor); let left = FULL - r.reduce((a, b) => a + b, 0);
      for (const a of [...x.keys()].sort((a, b) => (x[b] - r[b]) - (x[a] - r[a]))) if (left-- > 0) r[a]++;
      for (let a = 0; a < nA - 1; a++) out[o + a * N + h] = r[a];
    }
    o += (nA - 1) * N;
  }
  return out;
}
export function decodeTable(t, bytes) {
  const k = treeKey(t);
  if ([0, 1, 2, 3].some(i => bytes[i] !== ((k >>> (8 * i)) & 255)) || bytes.length !== 4 + t.nodes.reduce((s, n) => s + (n.actions.length - 1) * N, 0)) throw new Error('The preflop table data does not fit this version of the app.');
  let o = 4;
  for (const n of t.nodes) { n.data = bytes.subarray(o, o += (n.actions.length - 1) * N); }
  return t;
}
// The part of the table after the player at `seat` limps as the first one in. Everyone before them has folded. Its answers are solved in
// advance too (tools/build_limps.mjs), for two kinds of limper, and stored in data/limps-weak.bin and data/limps-all.bin: seat after seat,
// without what follows if this player folds instead.
//   weak = limps with weaker hands and raises the best (see weakLimps)      all = limps with every hand that is good enough, even aces
export const LIMPERS = ['weak', 'all'];
export function limpTree(table, seat) {
  let at = table.root; for (let p = 0; p < seat; p++) at = at.children[0];
  const t = buildTable({ typed: { at, to: LIMP } }); return { ...t, nodes: [t.root, ...t.nodes.slice(t.root.children[1].id)] };
}
// How a `weak` limper plays each hand, from any seat: [fold, limp] x 169. They limp with the hands the button would open, but not with the
// ones that are good enough to raise from the first seat.
export function weakLimps(table) {
  const out = new Float64Array(2 * N); let btn = table.root; for (let p = 0; p < 3; p++) btn = btn.children[0];
  for (let h = 0; h < N; h++) { const x = Math.max(0, chance(btn, 1, h) - chance(table.root, 1, h)); out[h] = 1 - x; out[N + h] = x; }
  return out;
}
export function decodeLimps(table, bytes) {
  let o = 0; const trees = [0, 1, 2, 3, 4].map(seat => { const t = limpTree(table, seat), size = 4 + t.nodes.reduce((s, n) => s + (n.actions.length - 1) * N, 0); return decodeTable(t, bytes.subarray(o, o += size)); });
  if (o !== bytes.length) throw new Error('The data for limps does not fit this version of the app.');
  return trees;
}
// How often hand class h takes action a
export function chance(n, a, h) {
  const last = n.actions.length - 1; if (a < last) return n.data[a * N + h] / FULL;
  let s = FULL; for (let k = 0; k < last; k++) s -= n.data[k * N + h]; return s / FULL;
}
// Everyone's range (169 weights per seat) at a decision or at the end of the betting
export function rangesAt(x) {
  const r = SEATS.map(() => new Float64Array(N).fill(1));
  for (let c = x, n = x.parent; n; c = n, n = n.parent) { const a = n.children.indexOf(c.as ?? c); for (let h = 0; h < N; h++) r[n.player][h] *= chance(n, a, h); }
  return r;
}
// Two or three players see the flop: the pot, the money behind and every range as text, ready for the postflop solver. Hands that get
// there less than 1% of the time are left out, or less than 5% with three players, where every hand costs much more time.
// seats and names: the players in the order they act after the flop. raiser: which of them raised last (0 = the first one).
// level: 0 = nobody raised (then raiser is null), 1 = single-raised, 2 = 3-bet, 3 = 4-bet pot. The ranges are oop and ip for two players, and a list (ranges) for three.
export function flopSpot(e) {
  const seats = [...e.alive].sort((a, b) => POST[a] - POST[b]), r = rangesAt(e), least = seats.length > 2 ? 0.05 : 0.01;
  const texts = seats.map(p => rangeToText(r[p].map(w => (w < least ? 0 : +w.toFixed(2)))));
  let c = e, n = e.parent; if (e.level) while (n.actions[n.children.indexOf(c)].kind !== 'raise') { c = n; n = n.parent; }
  return { level: e.level, raiser: e.level ? seats.indexOf(n.player) : null, pot: +e.pot.toFixed(2), stack: +(STACK - e.c[seats[0]]).toFixed(2), ...(seats.length > 2 ? { ranges: texts } : { oop: texts[0], ip: texts[1] }), seats, names: seats.map(p => SEATS[p]) };
}
