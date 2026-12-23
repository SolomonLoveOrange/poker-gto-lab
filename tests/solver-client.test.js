// The real client, solver thread and helper threads, run in Node through a small Web Worker stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, parseRange } from '../src/engine/poker.js';
import { buildTree, makeHands, Solver } from '../src/engine/postflop.js';
import { Coordinator, LocalHelper } from '../src/solver/coordinator.js';
import { SolverClient } from '../src/solver/client.js';
import { WebWorker } from './web-worker.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const cfg = { board: parseCards('Kh7d2c5s'), pot: 11, stack: 40, oopBets: [[], [50], [75]], ipBets: [[], [50], [75]], raises: [], maxRaises: 0 };
const weights = [parseRange('88, 66, K9s, A5s, 76s, 65s:0.001, A9o:0.001'), parseRange('KQs, 99, A9s, JTs, 87s, 72s:0.001')];
const settings = { target: 1, maxSeconds: 60, maxIters: 400, memLimit: 500, threads: 2, checkEvery: 5 };
async function withClient(fn, workers = true) {
  if (workers) globalThis.Worker = WebWorker; else delete globalThis.Worker;
  const c = new SolverClient();
  try { assert.equal(c.threaded, workers); await fn(c); } finally { c.dispose(); delete globalThis.Worker; }
}
const checkValues = (vals, H, pot) => {
  const tot = k => vals.map(v => v.weight.reduce((s, w, h) => s + (v.mass[h] > 0 ? w * v.mass[h] * (k ? v[k][h] : 1) : 0), 0));
  close(tot()[0], tot()[1], 1e-9, 'both players count the same deals');
  close((tot('ev')[0] + tot('ev')[1]) / tot()[0], pot, 1e-9, 'both EVs add up to the pot');
  close((tot('equity')[0] + tot('equity')[1]) / tot()[0], 1, 1e-9, 'both equities add up to 1');
  vals.forEach((v, p) => { assert.equal(v.cls.length, H[p].n); v.best.forEach((b, h) => assert.ok(!(b < v.ev[h] - 1e-9), 'nothing beats the best response')); });
};
const same = (a, b, tol) => a.forEach((v, p) => ['ev', 'best', 'equity', 'mass'].forEach(k => v[k].forEach((x, h) => close(x, b[p][k][h], tol, `${k} of hand ${h}`))));

test('results at the start of a spot cover both players, on one thread or split across helpers', async () => {
  const H = makeHands(cfg.board, weights), s = new Solver(buildTree(cfg), H);
  s.iterate(1); checkValues(s.rootValues(), H, cfg.pot); // true for any strategy, even an unsolved one
  s.iterate(24); const vals = s.rootValues(); checkValues(vals, H, cfg.pot);
  const rep = s.report([]); // the first player's numbers match the existing report
  rep.hands.forEach((h, k) => { close(h.ev, vals[0].ev[k], 1e-9, h.combo); close(h.equity, vals[0].equity[k], 1e-12, h.combo); });
  const c = new Coordinator(cfg, weights, [new LocalHelper(), new LocalHelper(), new LocalHelper()]);
  await c.start(); for (let i = 0; i < 25; i++) await c.iterateAsync();
  same(await c.rootValuesAsync(), vals, 1e-6);
});

test('bet sizes can differ by street', () => {
  const label = (n, i) => n.actions[i].label, root = buildTree({ ...cfg, oopBets: [[33], [50], [75]] }).root;
  assert.equal(label(root, 1), 'Bet 5.5'); // turn: 50% of 11
  assert.equal(label(root.children[0].children[0].children[0], 1), 'Bet 8.25'); // river: 75% of 11
  assert.equal(label(buildTree({ ...cfg, oopBets: [100] }).root, 1), 'Bet 11'); // one list still means every street
});

test('real threads give the same results for any thread count', () => withClient(async c => {
  const runs = [];
  for (const threads of [1, 3]) { const d = await c.solve(cfg, weights, { ...settings, threads }); assert.ok(d.converged && !d.stopped); runs.push({ t: d.t, v: await c.values() }); }
  assert.equal(runs[0].t, runs[1].t, 'stops at the same iteration'); assert.equal(runs[0].t % 5, 0);
  same(runs[1].v, runs[0].v, 1e-6);
  checkValues(runs[0].v, makeHands(cfg.board, weights), cfg.pot);
}));

test('a stopped or unfinished solve says so', () => withClient(async c => {
  const long = { ...settings, target: 1e-9 }, first = c.solve(cfg, weights, long);
  const second = c.solve(cfg, weights, long); // still waiting in the queue when Stop is pressed
  c.stop();
  for (const d of [await first, await second]) { assert.equal(d.stopped, true); assert.equal(d.converged, false); }
  const capped = await c.solve(cfg, weights, { ...long, maxIters: 10 });
  assert.deepEqual([capped.t, capped.stopped, capped.converged], [10, false, false]);
  const next = await c.solve(cfg, weights, settings);
  assert.ok(next.converged, 'an old Stop does not affect later solves');
}));

test('bad settings are refused and the solver keeps working', () => withClient(async c => {
  await assert.rejects(c.solve(cfg, weights, { ...settings, threads: undefined }), /settings/);
  await assert.rejects(c.solve(cfg, weights, { ...settings, memLimit: 0.001 }), /more than your/);
  await assert.rejects(c.values(), /Nothing solved/);
  assert.ok((await c.solve(cfg, weights, settings)).converged);
}));

test('closing the client ends its thread and everything waiting', () => withClient(async c => {
  const running = c.solve(cfg, weights, { ...settings, target: 1e-9 });
  setTimeout(() => c.dispose(), 50);
  await assert.rejects(running, /Stopped/);
  await assert.rejects(c.values(), /closed/);
}));

test('a crashed thread is replaced', () => withClient(async c => {
  const running = c.solve(cfg, weights, { ...settings, target: 1e-9 });
  c.w.onerror({ preventDefault() {} });
  await assert.rejects(running, /stopped or could not load/);
  assert.ok((await c.solve(cfg, weights, settings)).converged);
}));

test('without workers the same requests run inline', () => withClient(async c => {
  assert.ok((await c.solve(cfg, weights, settings)).converged);
  checkValues(await c.values(), makeHands(cfg.board, weights), cfg.pot);
  assert.equal((await c.equity(cfg.board, weights))[0].length, makeHands(cfg.board, weights)[0].n);
}, false));
