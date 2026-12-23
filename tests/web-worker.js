// Web Workers for Node tests: the browser's Worker, postMessage and onmessage on top of node:worker_threads,
// so tests can run the real client, solver thread and helper threads.
import { Worker as NodeWorker } from 'node:worker_threads';

export class WebWorker {
  constructor(url) {
    this.w = new NodeWorker(new URL('./web-worker-boot.js', import.meta.url), { workerData: { url: url.href } });
    this.w.on('message', data => this.onmessage?.({ data }));
    this.w.on('error', error => this.onerror?.({ error, preventDefault() {} }));
  }
  postMessage(data) { this.w.postMessage(data); }
  terminate() { return this.w.terminate(); }
}
