// Main-thread side of the solver: talks to the solving thread (or solves inline if workers are unavailable).
let inlineMod = null;
export class SolverClient {
  constructor() {
    this.id = 0; this.waiting = new Map();
    try {
      this.w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      this.w.onmessage = e => this.receive(e.data);
      this.w.onerror = e => { e.preventDefault?.(); this.failAll('The solver thread stopped. It may have run out of memory.'); };
    } catch { this.w = null; }
  }
  receive(m) {
    const p = this.waiting.get(m.id); if (!p) return;
    if (m.type === 'progress') { p.onProgress?.(m); return; }
    this.waiting.delete(m.id);
    if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.type === 'report' ? m.data : m);
  }
  failAll(msg) { for (const p of this.waiting.values()) p.reject(new Error(msg)); this.waiting.clear(); }
  send(type, payload, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.waiting.set(id, { resolve, reject, onProgress });
      if (this.w) this.w.postMessage({ type, id, ...payload });
      else this.inline({ type, id, ...payload });
    });
  }
  estimate(cfg, weights) { return this.send('estimate', { cfg, weights }); }
  solve(cfg, weights, settings, onProgress) { return this.send('solve', { cfg, weights, settings }, onProgress); }
  report(path) { return this.send('report', { path }); }
  equity(board, weights) { return this.send('equity', { board, weights }); }
  stop() { if (this.w) this.w.postMessage({ type: 'stop' }); else this.stopInline = true; }
  // fallback: same protocol, run in this thread
  async inline(m) {
    try {
      inlineMod ??= await import('./coordinator.js');
      const { Coordinator, LocalHelper, estimate } = inlineMod;
      if (m.type === 'estimate') return this.receive({ type: 'estimate', id: m.id, ...estimate(m.cfg, m.weights) });
      if (m.type === 'report') return this.receive({ type: 'report', id: m.id, data: await this.coord.reportAsync(m.path) });
      const est = estimate(m.cfg, m.weights);
      if (est.bytes > m.settings.memLimit * 1e6) throw new Error(`This spot needs about ${(est.bytes / 1e9).toFixed(1)} GB, more than your memory limit.`);
      this.stopInline = false;
      this.coord = new Coordinator(m.cfg, m.weights, est.stubs ? [new LocalHelper()] : []);
      await this.coord.start();
      const t0 = performance.now(); let expl = Infinity;
      while (!this.stopInline) {
        await this.coord.iterateAsync(); await new Promise(r => setTimeout(r, 0));
        if (this.coord.t % 5 === 0) {
          expl = await this.coord.exploitabilityAsync();
          const elapsed = (performance.now() - t0) / 1000;
          this.receive({ type: 'progress', id: m.id, phase: 'solve', t: this.coord.t, expl, elapsed });
          if (expl <= m.settings.target || elapsed >= m.settings.maxSeconds || this.coord.t >= m.settings.maxIters) break;
        }
      }
      if (!Number.isFinite(expl)) expl = await this.coord.exploitabilityAsync();
      this.receive({ type: 'done', id: m.id, t: this.coord.t, expl, elapsed: (performance.now() - t0) / 1000, stopped: this.stopInline });
    } catch (e) { this.receive({ type: 'error', id: m.id, message: e?.message || String(e) }); }
  }
}
