// The solving thread: runs the first street and coordinates helper threads for later streets.
import { Coordinator, LocalHelper, estimate } from './coordinator.js';
import { makeHands, Solver } from '../engine/postflop.js';
import { cardStr } from '../engine/poker.js';

class WorkerHelper {
  constructor() {
    this.w = new Worker(new URL('./helper-worker.js', import.meta.url), { type: 'module' });
    this.rid = 0; this.pending = new Map();
    this.w.onmessage = e => {
      const { rid, ok, res, error } = e.data, p = this.pending.get(rid);
      if (!p) return;
      this.pending.delete(rid);
      ok ? p.resolve(res) : p.reject(new Error(error));
    };
    this.w.onerror = e => { e.preventDefault?.(); for (const p of this.pending.values()) p.reject(new Error('A helper thread stopped (likely out of memory).')); this.pending.clear(); };
  }
  call(msg) { return new Promise((resolve, reject) => { const rid = ++this.rid; this.pending.set(rid, { resolve, reject }); this.w.postMessage({ rid, ...msg }); }); }
  terminate() { this.w.terminate(); }
}

let coord = null, helpers = [], stopFlag = false, queue = Promise.resolve();
const OOM = 'Not enough memory for this spot. Use fewer bet sizes or narrower ranges, or raise the memory limit.';
onmessage = e => {
  const m = e.data;
  if (m.type === 'stop') { stopFlag = true; return; }
  queue = queue.then(() => handle(m)).catch(err => postMessage({ type: 'error', id: m.id, message: err?.message === 'OOM' || err instanceof RangeError ? OOM : (err?.message || String(err)) }));
};
const tick = () => new Promise(r => setTimeout(r, 0));

async function handle(m) {
  if (m.type === 'estimate') { postMessage({ type: 'estimate', id: m.id, ...estimate(m.cfg, m.weights) }); return; }
  if (m.type === 'equity') {
    const H = makeHands(m.board, m.weights), s = new Solver({ root: null, pot: 1, stack: 0, board: m.board }, H);
    const out = [0, 1].map(p => { const eq = s.equity(m.board, p, H[1 - p].w); return Array.from({ length: H[p].n }, (_, h) => ({ combo: cardStr(H[p].c1[h]) + cardStr(H[p].c2[h]), cls: H[p].cls[h], w: H[p].w[h], eq: eq[h] })); });
    postMessage({ type: 'report', id: m.id, data: out });
    return;
  }
  if (m.type === 'report') {
    if (!coord) throw new Error('Nothing solved yet');
    postMessage({ type: 'report', id: m.id, data: await coord.reportAsync(m.path) });
    return;
  }
  if (m.type !== 'solve') return;
  const { cfg, weights, settings } = m;
  helpers.forEach(h => h.terminate?.()); helpers = []; coord = null;
  stopFlag = false;
  const est = estimate(cfg, weights);
  if (est.bytes > settings.memLimit * 1e6) throw new Error(`This spot needs about ${(est.bytes / 1e9).toFixed(1)} GB, more than your ${settings.memLimit >= 1000 ? settings.memLimit / 1000 + ' GB' : settings.memLimit + ' MB'} limit. Use fewer bet sizes, narrower ranges, or raise the memory limit in Solver settings.`);
  const K = est.stubs ? Math.max(1, Math.min(settings.threads, 16)) : 0;
  let threaded = true;
  try { for (let k = 0; k < K; k++) helpers.push(new WorkerHelper()); }
  catch { helpers.forEach(h => h.terminate?.()); helpers = K ? [new LocalHelper()] : []; threaded = false; }
  postMessage({ type: 'progress', id: m.id, phase: 'build', bytes: est.bytes, threads: threaded ? K : 1 });
  coord = new Coordinator(cfg, weights, helpers);
  await coord.start();
  const t0 = performance.now();
  let expl = Infinity, every = 1, since = 0, lastIter = 0, lastPost = 0;
  while (!stopFlag) {
    const a = performance.now();
    await coord.iterateAsync();
    lastIter = performance.now() - a;
    since++;
    await tick();
    const elapsed = (performance.now() - t0) / 1000;
    const timeUp = elapsed >= settings.maxSeconds, cap = coord.t >= settings.maxIters;
    if (since >= every || timeUp || stopFlag || cap) {
      since = 0;
      expl = await coord.exploitabilityAsync();
      // keep the accuracy checks to about a fifth of the work
      every = Math.max(lastIter > 500 ? 4 : 1, Math.min(25, Math.round(3000 / Math.max(1, lastIter))));
      postMessage({ type: 'progress', id: m.id, phase: 'solve', t: coord.t, expl, elapsed: (performance.now() - t0) / 1000 });
      lastPost = performance.now();
      if (expl <= settings.target || timeUp || cap) break;
    } else if (performance.now() - lastPost > 700) {
      postMessage({ type: 'progress', id: m.id, phase: 'solve', t: coord.t, expl, elapsed });
      lastPost = performance.now();
    }
  }
  if (!Number.isFinite(expl)) expl = await coord.exploitabilityAsync();
  postMessage({ type: 'done', id: m.id, t: coord.t, expl, elapsed: (performance.now() - t0) / 1000, stopped: stopFlag });
}
