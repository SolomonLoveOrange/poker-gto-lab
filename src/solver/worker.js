// The solving thread. It solves on the graphics card if the page asks for that (gpu.js), and otherwise on the processor: this
// thread then does the first street, and helper threads do the later streets (coordinator.js).
import { Coordinator, LocalHelper, boardEquity, checkSettings, estimate } from './coordinator.js';
import { GpuSolver, gpu, measure } from './gpu.js';

class WorkerHelper {
  constructor() {
    this.w = new Worker(new URL('./helper-worker.js', import.meta.url), { type: 'module' });
    this.rid = 0; this.pending = new Map(); this.dead = null;
    this.w.onmessage = e => {
      const { rid, ok, res, error } = e.data, p = this.pending.get(rid);
      if (!p) return;
      this.pending.delete(rid);
      ok ? p.resolve(res) : p.reject(new Error(error));
    };
    this.w.onerror = e => {
      e.preventDefault?.();
      this.dead = new Error('A helper thread stopped or could not load. It may have run out of memory.');
      for (const p of this.pending.values()) p.reject(this.dead);
      this.pending.clear();
    };
  }
  call(msg) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => { const rid = ++this.rid; this.pending.set(rid, { resolve, reject }); this.w.postMessage({ rid, ...msg }); });
  }
  terminate() { this.w.terminate(); }
}

// Stop applies to every request sent before it, including a solve still waiting in the queue.
let coord = null, helpers = [], stoppedUpTo = 0, queue = Promise.resolve();
const OOM = 'Not enough memory for this spot. Use fewer bet sizes or narrower ranges, or raise the memory limit.';
onmessage = e => {
  const m = e.data;
  if (m.type === 'stop') { stoppedUpTo = Math.max(stoppedUpTo, m.id); return; }
  queue = queue.then(() => handle(m)).catch(err => postMessage({ type: 'error', id: m.id, message: err?.message === 'OOM' || err instanceof RangeError ? OOM : (err?.message || String(err)) }));
};
const tick = () => new Promise(r => setTimeout(r, 0));
function release() { helpers.forEach(h => h.terminate?.()); helpers = []; coord?.destroy?.(); coord = null; }

async function handle(m) {
  if (m.type === 'card') { const c = await gpu(); postMessage({ type: 'report', id: m.id, data: c && { name: c.name, size: c.size, max: c.max, speed: await measure(c) } }); return; }
  if (m.type === 'equity') { postMessage({ type: 'report', id: m.id, data: boardEquity(m.board, m.weights) }); return; }
  if (m.type === 'report' || m.type === 'values') {
    if (!coord) throw new Error('Nothing solved yet');
    postMessage({ type: 'report', id: m.id, data: m.type === 'values' ? await coord.rootValuesAsync() : await coord.reportAsync(m.path, m.mode) });
    return;
  }
  if (m.type !== 'solve') return;
  release();
  try { await solve(m); } catch (err) { release(); throw err; } // a failed solve gives its memory back
}

const tooBig = (bytes, { memLimit }) => { if (bytes > memLimit * 1e6) throw new Error(`This spot needs about ${(bytes / 1e9).toFixed(1)} GB, more than your ${memLimit >= 1000 ? memLimit / 1000 + ' GB' : memLimit + ' MB'} limit. Use fewer bet sizes, narrower ranges, or raise the memory limit in Solver settings.`); };

async function solve(m) {
  const { id, cfg, weights, settings } = m; checkSettings(settings);
  const card = settings.card && await gpu(); let failed = false;
  if (card) {
    const g = new GpuSolver(cfg, weights, card, { work: settings.card.work, limit: settings.memLimit * 1e6 }); tooBig(g.bytes, settings);
    try { coord = g; postMessage({ type: 'progress', id, phase: 'build', bytes: g.bytes, card: true }); await g.start(); return await run(m, true); }
    catch (err) { console.warn('The graphics card could not solve this, so the processor does it.', err); release(); failed = true; }
  }
  const est = estimate(cfg, weights);
  if (failed && est.bytes > settings.memLimit * 1e6) throw new Error('OOM');          // the processor needs more memory than the card
  tooBig(est.bytes, settings);
  const K = est.stubs ? Math.max(1, Math.min(settings.threads, 16)) : 0;
  let threaded = true;
  try { for (let k = 0; k < K; k++) helpers.push(new WorkerHelper()); }
  catch { helpers.forEach(h => h.terminate?.()); helpers = K ? [new LocalHelper()] : []; threaded = false; }
  postMessage({ type: 'progress', id, phase: 'build', bytes: est.bytes, threads: threaded ? K : 1 });
  coord = new Coordinator(cfg, weights, helpers);
  await coord.start(); await run(m, false);
}

// Rounds until the answer is good enough, time is up, or the player stops it
async function run({ id, settings }, card) {
  const t0 = performance.now(), stopped = () => id <= stoppedUpTo;
  const less = coord.P > 2 ? 2 : 1; let expl = Infinity, every = settings.checkEvery || (card ? 10 : 1), since = 0, lastIter = 0, lastPost = 0;
  while (!stopped()) {
    const a = performance.now();
    await coord.iterateAsync();
    lastIter = performance.now() - a;
    since++;
    if (!card) await tick();                                                         // lets a Stop come in. Waiting for the card does that too.
    const elapsed = (performance.now() - t0) / 1000;
    const timeUp = elapsed >= settings.maxSeconds, cap = coord.t >= settings.maxIters;
    if (since >= every || timeUp || stopped() || cap) {
      since = 0;
      expl = await coord.exploitabilityAsync();
      // Checking the accuracy takes as long as a round. On the card: after every tenth more rounds. On the processor: about a fifth of
      // the work, which depends on this computer's speed. With three players a check takes twice as long, so there are half as many. Callers that need repeatable results ask for a fixed interval (checkEvery).
      every = settings.checkEvery || less * (card ? Math.max(4, Math.round(coord.t / 10)) : Math.max(lastIter > 500 ? 4 : 1, Math.min(25, Math.round(3000 / Math.max(1, lastIter)))));
      postMessage({ type: 'progress', id, phase: 'solve', t: coord.t, expl, elapsed: (performance.now() - t0) / 1000 });
      lastPost = performance.now();
      if (expl <= settings.target || timeUp || cap) break;
    } else if (performance.now() - lastPost > 700) {
      postMessage({ type: 'progress', id, phase: 'solve', t: coord.t, expl, elapsed });
      lastPost = performance.now();
    }
  }
  if (!Number.isFinite(expl)) expl = await coord.exploitabilityAsync();
  postMessage({ type: 'done', id, t: coord.t, expl, elapsed: (performance.now() - t0) / 1000, stopped: stopped(), converged: expl <= settings.target, card });
}
