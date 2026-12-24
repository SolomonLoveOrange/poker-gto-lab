// Solving on the graphics card (WebGPU). The same method and the same tree as the Coordinator, and the same requests.
// The betting on a street looks the same for every card that is dealt, so the tree is kept once per street as a "plan". Each step
// of the plan is worked out for all boards, all hands and all nodes of the same depth at once.
import { makeBuilder, makeHands, Solver } from '../engine/postflop.js';
import { evalHand, parseCards, parseRange } from '../engine/poker.js';
import { swaps, dealt, after } from '../engine/suits.js';
import { shaders, MAX_ACTIONS, NODE } from './shaders.js';

const MODES = { cfr: 0, again: 0, ev: 1, br: 2 }, STEP = 256, LANES = 32, U = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 }; // as in GPUBufferUsage

// A 16-bit number as a normal one
const fromHalf = x => { const e = (x >> 10) & 31, m = x & 1023, v = e ? (1 + m / 1024) * 2 ** (e - 15) : m * 2 ** -24; return x >> 15 ? -v : v; };

// The graphics card, or null. Asked once.
let asked = null;
export const gpu = () => (asked ??= (async () => {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info?.isFallbackAdapter) return null;            // no card, or one that only pretends
  const L = adapter.limits, half = adapter.features.has('shader-f16'), device = await adapter.requestDevice({ requiredFeatures: half ? ['shader-f16'] : [], requiredLimits: { maxBufferSize: L.maxBufferSize, maxStorageBufferBindingSize: L.maxStorageBufferBindingSize } });
  const module = device.createShaderModule({ code: shaders(LANES, half) }), vis = 4, buffer = (binding, type, extra) => ({ binding, visibility: vis, buffer: { type, ...extra } });
  const layout = device.createBindGroupLayout({ entries: [buffer(0, 'uniform', { hasDynamicOffset: true, minBindingSize: 128 }), buffer(1, 'uniform'), buffer(2, 'read-only-storage'), ...[3, 4, 5, 6].map(i => buffer(i, 'storage'))] });
  const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] }), pipes = {};
  await Promise.all(['down', 'up', 'fold', 'show', 'deal'].map(async entryPoint => { pipes[entryPoint] = await device.createComputePipelineAsync({ layout: pl, compute: { module, entryPoint } }); }));
  const card = { device, layout, pipes, max: Math.min(L.maxBufferSize, L.maxStorageBufferBindingSize) & ~255, name: `${adapter.info?.vendor || ''} ${adapter.info?.architecture || ''}`.trim(), lost: false, size: half ? 2 : 4 };
  device.lost.then(() => { card.lost = true; asked = null; });
  return card;
})().catch(e => { console.error(e); return null; }));

// ---------- the plan ----------
// Every node of every street once, for one of the cards that can come. street 0 is the one the spot starts on.
export function makePlan(cfg, H, sameSuits = true) {
  const b = makeBuilder(cfg, { split: 'all' }), first = cfg.board.length - 3, streets = 3 - first, nodes = [];
  const add = (n, street, depth, parent) => {
    const t = { id: nodes.length, n, type: n.type, street, depth, parent, kids: [] }; nodes.push(t);
    if (n.type === 'player') t.kids = n.children.map(c => add(c, street, depth + 1, t));
    else if (n.type === 'chance') t.kids = [add(b.child(n.board, n.contrib, n.street - 1, n.allin, n.cards[0]), street + 1, 0, t)];
    return t;
  };
  add(b.round(cfg.board.slice(), [0, 0], first), 0, 0, null);
  // Boards of every street, without the ones that are the same with other suits
  const boards = [[{ board: cfg.board, dealt: [], parent: 0, list: swaps(cfg.board, H, sameSuits) }]], base = boards[0][0].list;
  for (let s = 1; s < streets; s++) {
    boards.push([]);
    boards[s - 1].forEach((p, i) => {
      const cards = []; for (let c = 0; c < 52; c++) if (!p.board.includes(c)) cards.push(c);
      const at = new Map();
      p.deals = dealt(cards, p.list).map(d => {
        if (!at.has(d.solve)) { at.set(d.solve, boards[s].length); boards[s].push({ board: [...p.board, d.solve], dealt: [...p.dealt, d.solve], parent: i, list: after(p.list, d.solve) }); }
        return { ...d, at: at.get(d.solve) };
      });
    });
  }
  let floats = 0; const nH = H.map(h => h.n);
  for (const t of nodes) if (t.type === 'player') { t.size = boards[t.street].length * t.n.actions.length * nH[t.n.player]; floats += t.size; }
  return { nodes, boards, streets, swaps: base, numbers: floats };
}

// ---------- the solver ----------
export class GpuSolver extends Solver {
  // work: the most bytes that reach or values may take at once. More is a little faster. limit: the most bytes for everything together, if possible
  constructor(cfg, weights, card, { sameSuits = true, work = 1.2e9, limit = Infinity } = {}) {
    const H = makeHands(cfg.board, weights);
    super({ root: null, pot: cfg.pot, stack: cfg.stack, board: cfg.board.slice() }, H);
    this.card = card; this.work = work; this.limit = limit; this.plan = makePlan(cfg, H, sameSuits); this.programs = new Map(); this.made = []; this.ready = false;
    const mass = Math.max(...H.map(h => h.w.reduce((s, x) => s + x, 0)), 1); this.scale = 2000 / ((cfg.pot + cfg.stack) * mass);
    this.arrange();
  }
  buffer(size, usage) { const b = this.card.device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage }); this.made.push(b); return b; }
  destroy() { for (const b of this.made) b.destroy(); this.made = []; }

  // Gives every number its place. Needs no card yet, so a page can also use it to see how much memory a spot takes (bytes).
  arrange() {
    const { max, size } = this.card, { nodes, boards, streets } = this.plan, [n0, n1] = this.H.map(h => h.n), wide = this.wide = Math.max(n0, n1);
    // What is learned (regrets and strategy totals): kept for the whole solve, in pieces that fit in one buffer
    this.lists = this.group(max);
    const pieces = [0];
    for (const g of this.groups.flatMap(G => G.layers)) {
      const long = g.nodes[0].size * g.nodes.length; if ((pieces.at(-1) + long) * size > max) pieces.push(0);
      g.piece = pieces.length - 1; g.nodes.forEach((t, i) => { t.piece = g.piece; t.at = pieces[g.piece] + i; t.by = g.nodes.length; }); pieces[g.piece] += long;
    }
    // Room for reach and values. The boards of the second street are done in batches, so this stays small.
    const perBoard = Array.from({ length: streets }, () => [0, 0]);
    for (const t of nodes) { perBoard[t.street][1] += wide; if (t.parent?.type === 'player') perBoard[t.street][0] += this.H[t.parent.n.player].n; }
    const count = boards.map(b => b.length), kept = pieces.reduce((s, x) => s + 2 * x * size, 0);
    const room = [0, 1].map(k => () => perBoard.reduce((s, x, i) => s + x[k] * (this.most[i] ?? 0), n0 + n1) * 4);
    for (let parts = 1; ; parts++) {
      this.batches = streets === 3 ? this.split(parts) : [[0, count[1] || 0, 0, 0]]; this.most = [1, Math.max(...this.batches.map(c => c[1])), Math.max(...this.batches.map(c => c[3]))];
      const [a, b] = room.map(f => f()); if ((Math.max(a, b) <= Math.min(max, this.work) && kept + a + b <= this.limit) || streets < 3 || parts >= count[1]) break;
    }
    let r = n0 + n1, v = 0;
    nodes[0].reach = [{ at: 0, by: 1, street: 0 }, { at: n0, by: 1, street: 0 }];
    this.groups.forEach((G, s) => {
      for (const g of [...G.layers, G.fold, G.show, G.chance]) { g.nodes.forEach((t, i) => { t.value = { at: v + i, by: g.nodes.length }; }); v += wide * this.most[s] * g.nodes.length; }
      for (const g of G.layers) for (let a = 0; a < g.actions; a++) { g.nodes.forEach((t, i) => { t.kids[a].own = { at: r + i, by: g.nodes.length, street: s }; }); r += this.H[g.player].n * this.most[s] * g.nodes.length; }
    });
    for (const t of nodes) if (t.parent) { t.reach = [...t.parent.reach]; if (t.own) t.reach[t.parent.n.player] = t.own; }
    this.sizes = { pieces, reach: r * 4, value: v * 4 }; this.bytes = kept + (r + v) * 4;
  }
  async start() {
    const { device, max, size } = this.card, { pieces, reach, value } = this.sizes; if (Math.max(reach, value) > max) throw new Error('OOM');
    device.pushErrorScope('out-of-memory'); device.pushErrorScope('validation');
    this.kept = pieces.map(x => [0, 1].map(() => this.buffer(x * size, U.STORAGE | U.COPY_SRC | U.COPY_DST)));
    this.reach = this.buffer(reach, U.STORAGE | U.COPY_DST); this.value = this.buffer(value, U.STORAGE | U.COPY_SRC);
    this.round = this.buffer(16, U.UNIFORM | U.COPY_DST);
    this.table = this.makeTable(this.plan.swaps);
    device.queue.writeBuffer(this.reach, 0, Float32Array.from([...this.H[0].w, ...this.H[1].w]));
    const bad = await device.popErrorScope(), full = await device.popErrorScope();
    if (full) throw new Error('OOM'); if (bad) throw new Error(bad.message);
  }
  // The boards of the second street in `parts` groups of about the same size: [first, how many, first on the third street, how many]
  split(parts) {
    const { boards } = this.plan, n = boards[1].length, first = []; boards[2].forEach((b, i) => { first[b.parent] ??= i; }); first[n] = boards[2].length;
    const out = []; let a = 0;
    for (let k = 1; k <= parts && a < n; k++) { let z = a + 1; while (z < n && (k === parts || first[z] < boards[2].length * k / parts)) z++; out.push([a, z - a, first[a], first[z] - first[a]]); a = z; }
    return out;
  }
  // Everything the programs look up: nodes, cards, swaps, boards, and the hands sorted by strength for every full board
  makeTable(list) {
    const { nodes, boards, streets } = this.plan, H = this.H, parts = [], f = new DataView(new ArrayBuffer(4)), bits = x => { f.setFloat32(0, x); return f.getUint32(0); }; let at = 0;
    const put = a => { const u = a instanceof Uint32Array ? a : Uint32Array.from(a), o = at; parts.push(u); at += u.length; return o; }, T = this.T = {};
    const N = new Uint32Array(nodes.length * NODE);
    for (const t of nodes) {
      const o = t.id * NODE, c = t.n.contrib || [0, 0];
      if (t.kids.length > MAX_ACTIONS) throw new Error('Too many bet sizes.');
      N.set([t.at || 0, t.by || 0, t.value.at, t.value.by, ...t.reach.flatMap(x => [x.at, x.by, x.street]), bits(c[0]), bits(c[1]), t.n.loser ?? 0], o);
      t.kids.forEach((k, a) => { N.set([k.value.at, k.value.by], o + 16 + 2 * a); if (k.own) N.set([k.own.at, k.own.by], o + 32 + 2 * a); });
    }
    T.nodes = put(N); T.lists = put(this.lists);
    T.cards = H.map(h => put(h.idx.map((_, k) => h.c1[k] | (h.c2[k] << 8)))); T.same = this.same.map(s => put(Uint32Array.from(s, x => (x < 0 ? 0xffffffff : x))));
    T.swap = H.map((h, p) => { const a = new Uint32Array(list.length * h.n); list.forEach((s, i) => a.set(s.hands[p], i * h.n)); return put(a); });
    const orders = new Map(), sorted = [], last = boards.at(-1);
    const no = last.map(b => { const key = [...b.board].sort((x, y) => x - y).join(); if (!orders.has(key)) { orders.set(key, sorted.length); sorted.push(b.board); } return orders.get(key); });
    T.boards = boards.map((l, s) => put(l.flatMap((b, i) => [b.parent, (b.dealt[0] ?? 255) | ((b.dealt[1] ?? 255) << 8), s === streets - 1 ? no[i] : 0])));
    T.deal = boards.slice(0, -1).map(l => put(l.flatMap(p => p.deals.map(d => d.at | (list.indexOf(d.swap) << 16)))));
    T.orderWide = 2 + 2 * (H[0].n + H[1].n); T.order = put(this.sortHands(sorted, T.orderWide));
    const b = this.buffer(at * 4, U.STORAGE | U.COPY_DST); let o = 0;
    for (const p of parts) { this.card.device.queue.writeBuffer(b, o, p); o += p.byteLength; }
    return b;
  }
  sortHands(list, width) {
    const out = new Uint32Array(list.length * width), H = this.H, all = Int32Array.from(new Set([...H[0].idx, ...H[1].idx])), pos = H.map(h => new Map(Array.from(h.idx, (c, k) => [c, k])));
    const at = all.length, c1 = new Int8Array(at), c2 = new Int8Array(at), of = pos.map(m => Int32Array.from(all, c => m.get(c) ?? -1));
    for (let p = 0; p < 2; p++) for (let i = 0; i < at; i++) if (of[p][i] >= 0) { c1[i] = H[p].c1[of[p][i]]; c2[i] = H[p].c2[of[p][i]]; }
    const keys = new Float64Array(at), cards = new Array(7);
    list.forEach((board, b) => {
      let n = 0; for (let i = 0; i < 5; i++) cards[i + 2] = board[i];
      for (let i = 0; i < at; i++) if (!board.includes(c1[i]) && !board.includes(c2[i])) { cards[0] = c1[i]; cards[1] = c2[i]; keys[n++] = evalHand(cards) * 2048 + i; }
      const s = keys.subarray(0, n).sort(), o = b * width, start = [o + 2, o + 2 + 2 * H[0].n], cnt = [0, 0];
      for (let a = 0; a < n;) {                                             // one group of hands of the same strength after the other
        const str = Math.floor(s[a] / 2048), lo = [cnt[0], cnt[1]]; let z = a;
        for (; z < n && Math.floor(s[z] / 2048) === str; z++) { const i = s[z] % 2048; for (let p = 0; p < 2; p++) if (of[p][i] >= 0) out[start[p] + 2 * cnt[p]++] = of[p][i] | (c1[i] << 11) | (c2[i] << 17); }
        for (let p = 0; p < 2; p++) for (let k = lo[p]; k < cnt[p]; k++) out[start[p] + 2 * k + 1] = lo[1 - p] | (cnt[1 - p] << 16);
        a = z;
      }
      out[o] = cnt[0]; out[o + 1] = cnt[1];
      for (let p = 0; p < 2; p++) for (let h = 0, k = cnt[p]; h < H[p].n; h++) if (board.includes(H[p].c1[h]) || board.includes(H[p].c2[h])) out[start[p] + 2 * k++] = h;
    });
    return out;
  }

  // Nodes that are worked out together: the decisions of a street with the same depth, player and number of actions, and its ends by type
  group(max) {
    const { nodes, streets } = this.plan, lists = []; let used = 0;
    const list = (nodes, extra) => { const g = { nodes, at: used, ...extra }; lists.push(...nodes.map(t => t.id)); used += nodes.length; return g; };
    this.groups = Array.from({ length: streets }, (_, s) => {
      const on = type => nodes.filter(t => t.street === s && t.type === type), layers = [];
      for (const t of on('player')) {
        const key = [t.depth, t.n.player, t.kids.length].join(); let l = layers.findLast(l => l.key === key);
        if (!l || (l.nodes.length + 1) * t.size * this.card.size > max / 2) layers.push(l = { key, nodes: [] });
        l.nodes.push(t);
      }
      return { layers: layers.sort((a, b) => a.nodes[0].depth - b.nodes[0].depth).map(l => list(l.nodes, { player: l.nodes[0].n.player, actions: l.nodes[0].kids.length })), fold: list(on('fold')), show: list(on('show')), chance: list(on('chance')) };
    });
    return Uint32Array.from(lists);
  }

  // The steps of one walk through the whole tree, for the hands of player `me`. Made once and used every round.
  // only: just this batch of boards, for a report on a later street
  program(me, mode, only = -1) {
    const key = `${me}|${mode}|${only}`; if (this.programs.has(key)) return this.programs.get(key);
    const { device, layout, pipes } = this.card, { streets, boards } = this.plan, T = this.T, H = this.H, steps = [], cuts = [];
    const step = (pipe, g, street, batch, x, y, z, o = {}) => {
      if (!g.nodes.length) return;
      const [b1, , b2] = batch || [0, 0, 0], u = new Uint32Array(STEP / 4), f = new Float32Array(u.buffer), p = g.player ?? 0;
      u.set([T.lists + g.at, g.nodes.length, me, MODES[mode], street, b1, b2, o.deals || 0, H[0].n, H[1].n, this.wide, o.first ? 1 : 0, p, H[p].n, 0, 0,
        T.cards[0], T.cards[1], T.same[0], T.same[1], T.swap[0], T.swap[1], T.boards[0], T.boards[1] ?? 0, T.boards[2] ?? 0, T.deal[street] ?? 0, T.order, T.orderWide, T.nodes, g.actions || 0, o.below || 0, o.boards || y]);
      f[14] = o.inv || 0; f[15] = this.tree.pot;
      steps.push({ pipe, u, piece: g.piece || 0, dims: [x, y, z] });
    };
    const many = (s, b) => (s === 0 ? 1 : s === 1 ? b[1] : b[3]), per = (p, g) => Math.ceil(H[p].n * g.nodes.length / 64);
    // Your own reach is only needed to learn: it is the weight of your strategy in the average. In 'again' it is still there from the last walk.
    const down = (s, b) => { for (const g of this.groups[s].layers) if (mode === 'cfr' || g.player !== me) step('down', g, s, b, per(g.player, g), many(s, b), 1); };
    const ends = (s, b) => { const G = this.groups[s]; const f = Math.ceil(G.fold.nodes.length * many(s, b) / LANES); step('fold', G.fold, s, b, Math.min(f, 1024), Math.ceil(f / 1024), 1, { boards: many(s, b) }); step('show', G.show, s, b, Math.ceil(G.show.nodes.length / LANES), many(s, b), 1); };
    const up = (s, b) => { for (const g of [...this.groups[s].layers].reverse()) step('up', g, s, b, per(me, g), many(s, b), 1); };
    const deal = (s, b, first) => { const g = this.groups[s].chance, deals = boards[s][0].deals?.length; step('deal', g, s, b, per(me, g), many(s, b), 1, { deals, inv: 1 / (deals - 4), below: many(s + 1, b), first }); };
    down(0); cuts.push(steps.length);
    if (streets > 1) this.batches.forEach((b, k) => {
      if (only >= 0 && k !== only) return;
      down(1, b); if (streets > 2) { down(2, b); ends(2, b); up(2, b); deal(1, b, true); }
      ends(1, b); up(1, b); deal(0, b, k === 0 || only >= 0); cuts.push(steps.length);
    });
    ends(0); up(0); cuts.push(steps.length);
    const settings = this.buffer(steps.length * STEP, U.UNIFORM | U.COPY_DST), all = new Uint32Array(steps.length * STEP / 4);
    steps.forEach((s, i) => all.set(s.u, i * STEP / 4)); device.queue.writeBuffer(settings, 0, all);
    const binds = this.kept.map(([regret, total]) => device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: settings, size: STEP } }, ...[this.round, this.table, regret, total, this.reach, this.value].map((buffer, i) => ({ binding: i + 1, resource: { buffer } }))] }));
    const program = { steps: steps.map((s, i) => ({ name: s.pipe, pipe: pipes[s.pipe], bind: binds[s.piece], offset: i * STEP, dims: s.dims })), cuts };
    this.programs.set(key, program); return program;
  }
  // Every batch is sent on its own, so the screen stays smooth on slower cards
  run(me, mode, only) {
    if (MODES[mode]) this.ready = false;                                     // reach is that of the average strategy now
    const { device } = this.card, { steps, cuts } = this.program(me, mode, only); let i = 0;
    for (const cut of cuts) {
      if (i === cut) continue;
      const enc = device.createCommandEncoder(), pass = enc.beginComputePass();
      for (; i < cut; i++) { const s = steps[i]; pass.setPipeline(s.pipe); pass.setBindGroup(0, s.bind, [s.offset]); pass.dispatchWorkgroups(...s.dims); }
      pass.end(); device.queue.submit([enc.finish()]);
    }
  }
  // Numbers from the card that lie `by` steps apart: parts = [[buffer, { at, by }, skip, how many], …]
  async read(parts) {
    const { device } = this.card, cut = parts.map(([from, p, skip, n]) => { const size = this.kept.some(k => k.includes(from)) ? this.card.size : 4, a = (p.at + skip * p.by) * size, start = a & ~3; return { from, start, size, first: (a - start) / size, long: Math.ceil((a - start + ((n - 1) * p.by + 1) * size) / 4) * 4 }; });
    const b = device.createBuffer({ size: cut.reduce((s, c) => s + c.long, 0), usage: U.MAP_READ | U.COPY_DST }), enc = device.createCommandEncoder(); let at = 0;
    for (const c of cut) { enc.copyBufferToBuffer(c.from, c.start, b, at, c.long); c.at = at; at += c.long; }
    device.queue.submit([enc.finish()]); await b.mapAsync(1); const all = b.getMappedRange().slice(0); b.destroy();
    return parts.map(([, p, , n], i) => { const c = cut[i], v = c.size === 2 ? new Uint16Array(all, c.at, c.long / 2) : new Float32Array(all, c.at, c.long / 4); return Float64Array.from({ length: n }, (_, k) => { const x = v[c.first + k * p.by]; return c.size === 2 ? fromHalf(x) : x; }); });
  }

  // ---------- the same requests as the Coordinator ----------
  // What is kept of older rounds in round t: of regrets above and below zero, and of the average strategy
  recipe(t) { const x = Math.pow(t, 1.5); return [x / (x + 1), 0.5, Math.pow(t / (t + 1), 2)]; }
  async iterateAsync() {
    this.card.device.queue.writeBuffer(this.round, 0, Float32Array.from([...this.recipe(++this.t), this.scale]));
    for (const me of [0, 1]) { this.run(me, this.ready ? 'again' : 'cfr'); this.ready = this.batches.length === 1; }
    await this.card.device.queue.onSubmittedWorkDone();
    if (this.card.lost) throw new Error('The graphics card stopped.');
  }
  async rootOf(me, mode) { this.run(me, mode); return (await this.read([[this.value, this.plan.nodes[0].value, 0, this.H[me].n]]))[0]; }
  async exploitabilityAsync() { return this.explFrom([await this.rootOf(0, 'br'), await this.rootOf(1, 'br')]); }
  async rootValuesAsync() { const out = []; for (const me of [0, 1]) out.push(this.rootTotals(me, await this.rootOf(me, 'ev'), await this.rootOf(me, 'br'))); return out; }
  async reportAsync(path, mode = 'ev') {
    const { nodes, boards } = this.plan, reach = this.H.map(h => Float64Array.from(h.w));
    // map: my hand on the real board -> the hand that was solved. Cards of a suit that was not solved are looked up in the one that was.
    let t = nodes[0], at = 0, board = this.tree.board.slice(), order = [0, 1, 2, 3], map = this.H.map(h => Int32Array.from({ length: h.n }, (_, i) => i));
    const real = (list, p, times) => { const n = this.H[p].n, out = new Float64Array(times * n); for (let a = 0; a < times; a++) for (let h = 0; h < n; h++) out[a * n + h] = list[a * n + map[p][h]]; return out; };
    const learned = async t => { const p = t.n.player, k = t.kids.length * this.H[p].n; return real((await this.read([[this.kept[t.piece][1], t, at * k, k]]))[0], p, t.kids.length); };
    const shown = async t => { // this node on the real board, as Solver.describe wants it
      const n = { type: t.type, board, contrib: t.n.contrib, loser: t.n.loser, player: t.n.player, street: t.n.street, actions: t.n.actions, children: t.kids.map(k => ({ type: k.type })) };
      if (t.type === 'chance') { n.cards = []; for (let c = 0; c < 52; c++) if (!board.includes(c)) n.cards.push(c); }
      if (t.type === 'player') n.ssum = await learned(t);
      return n;
    };
    for (const step of path) {
      if (t.type === 'chance') {
        const d = board.includes(step.c) ? null : boards[t.street][at].deals.find(d => d.card === ((step.c & ~3) | order[step.c & 3])); if (!d) throw new Error('That card is not available here');
        for (const p of [0, 1]) { for (const h of this.H[p].withCard[step.c]) reach[p][h] = 0; map[p] = map[p].map(h => d.swap.hands[p][h]); }
        order = order.map(s => d.swap.order[s]); board = [...board, step.c]; at = d.at; t = t.kids[0];
      } else if (t.type === 'player') {
        const p = t.n.player, n = this.H[p].n, s = this.strategy(await shown(t), true, new Float64Array(t.kids.length * n));
        for (let h = 0; h < n; h++) reach[p][h] *= s[step.a * n + h];
        t = t.kids[step.a];
      } else break;
    }
    const node = await shown(t); let actEV = null;
    if (t.type === 'player') {
      const me = t.n.player, n = this.H[me].n, second = t.street === 2 ? boards[2][at].parent : at, k = t.street ? this.batches.findIndex(b => second >= b[0] && second < b[0] + b[1]) : -1;
      const i = t.street === 0 ? 0 : at - this.batches[k][t.street === 1 ? 0 : 2];
      this.run(me, mode, k); actEV = (await this.read(t.kids.map(c => [this.value, c.value, i * this.wide, n]))).map(v => real(v, me, 1));
    }
    return this.describe(node, reach, actEV);
  }
}

// How fast this card is. 1 = the card that the times in ui/setup.js were measured on. Works on a small flop for a moment.
const USUAL = 10;                                                            // milliseconds for one round of it on that card
export async function measure(card) {
  const hands = parseRange('22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, A2o+, K8o+, Q9o+, J9o+, T9o'), sizes = [[33, 75], [75], [75]];
  const g = new GpuSolver({ board: parseCards('9h8h2h'), pot: 10, stack: 60, oopBets: sizes, ipBets: sizes, raises: [], maxRaises: 0 }, [hands, hands], card, { work: 2e8 });
  try {
    await g.start(); let best = Infinity; const t0 = performance.now();
    while (g.t < 4 || performance.now() - t0 < 150) { const t = performance.now(); await g.iterateAsync(); if (g.t > 1) best = Math.min(best, performance.now() - t); }
    return USUAL / best;
  } finally { g.destroy(); }
}
