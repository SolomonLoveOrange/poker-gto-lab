// Main-thread side of the solver: talks to the solving thread (or solves inline if workers are unavailable).
let inlineMod = null;
export class SolverClient {
  constructor() { this.id = 0; this.waiting = new Map(); this.closed = false; this.start(); }
  start() {
    try {
      const w = this.w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      w.onmessage = e => this.receive(e.data);
      // A crashed thread never answers again: drop it, and let the next request start a new one.
      w.onerror = e => { e.preventDefault?.(); w.terminate(); this.w = undefined; this.failAll('The solver thread stopped or could not load. It may have run out of memory.'); };
    } catch { this.w = null; }
  }
  get threaded() { return !!this.w; }
  receive(m) {
    const p = this.waiting.get(m.id); if (!p) return;
    if (m.type === 'progress') { p.onProgress?.(m); return; }
    this.waiting.delete(m.id);
    if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.type === 'report' ? m.data : m);
  }
  failAll(msg) { const all = [...this.waiting.values()]; this.waiting.clear(); for (const p of all) p.reject(new Error(msg)); }
  send(type, payload, onProgress) {
    if (this.closed) return Promise.reject(new Error('This solver was closed.'));
    if (this.w === undefined) this.start();
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.waiting.set(id, { resolve, reject, onProgress });
      if (this.w) this.w.postMessage({ type, id, ...payload });
      else this.inline({ type, id, ...payload });
    });
  }
  // The graphics card: { name, size, max, speed } (see gpu.js), or null if there is none that can solve
  card() { return this.send('card', {}); }
  // settings: { target (% of pot), maxSeconds, maxIters, memLimit (MB), threads, card? ({ work }: use the graphics card), checkEvery? (fixed accuracy-check interval) }
  // Resolves to { t, expl, elapsed, stopped, converged, card }: only a converged solve reached its target.
  solve(cfg, weights, settings, onProgress) { return this.send('solve', { cfg, weights, settings }, onProgress); }
  // mode: 'ev', or 'br' to compare actions fairly (see Solver.reportFrom)
  report(path, mode) { return this.send('report', { path, mode }); }
  // EV and equity of every hand at the start of the solved spot, for both players: [OOP, IP]
  values() { return this.send('values', {}); }
  equity(board, weights) { return this.send('equity', { board, weights }); }
  // Stops everything requested so far; later requests run normally.
  stop() { this.stoppedUpTo = this.id; this.w?.postMessage({ type: 'stop', id: this.id }); }
  // Ends the solver thread at once and frees its memory (ending it also ends its helper threads).
  dispose() { this.closed = true; this.stoppedUpTo = Infinity; this.w?.terminate(); this.w = null; this.coord = null; this.failAll('Stopped.'); }
  // fallback: same protocol, run in this thread
  async inline(m) {
    try {
      inlineMod ??= await import('./coordinator.js');
      const { Coordinator, LocalHelper, boardEquity, checkSettings, estimate } = inlineMod;
      if (m.type === 'card') return this.receive({ type: 'report', id: m.id, data: null }); // without threads there is only the processor
      if (m.type === 'equity') return this.receive({ type: 'report', id: m.id, data: boardEquity(m.board, m.weights) });
      if (m.type === 'report' || m.type === 'values') {
        if (!this.coord) throw new Error('Nothing solved yet');
        return this.receive({ type: 'report', id: m.id, data: m.type === 'values' ? await this.coord.rootValuesAsync() : await this.coord.reportAsync(m.path, m.mode) });
      }
      const set = m.settings, stopped = () => m.id <= (this.stoppedUpTo || 0);
      checkSettings(set);
      const est = estimate(m.cfg, m.weights);
      if (est.bytes > set.memLimit * 1e6) throw new Error(`This spot needs about ${(est.bytes / 1e9).toFixed(1)} GB, more than your memory limit.`);
      const coord = this.coord = new Coordinator(m.cfg, m.weights, est.stubs ? [new LocalHelper()] : []);
      await coord.start();
      const t0 = performance.now(); let expl = Infinity;
      while (!stopped()) {
        await coord.iterateAsync(); await new Promise(r => setTimeout(r, 0));
        const elapsed = (performance.now() - t0) / 1000, end = elapsed >= set.maxSeconds || coord.t >= set.maxIters;
        if (coord.t % (set.checkEvery || 5) === 0 || end) {
          expl = await coord.exploitabilityAsync();
          this.receive({ type: 'progress', id: m.id, phase: 'solve', t: coord.t, expl, elapsed });
          if (expl <= set.target || end) break;
        }
      }
      if (!Number.isFinite(expl)) expl = await coord.exploitabilityAsync();
      this.receive({ type: 'done', id: m.id, t: coord.t, expl, elapsed: (performance.now() - t0) / 1000, stopped: stopped(), converged: expl <= set.target });
    } catch (e) { this.receive({ type: 'error', id: m.id, message: e?.message || String(e) }); }
  }
}
