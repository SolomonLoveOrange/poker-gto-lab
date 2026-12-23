// Runs inside each test worker: sets up what a browser worker expects, then loads the real worker file.
import { parentPort, workerData } from 'node:worker_threads';
import { WebWorker } from './web-worker.js';

globalThis.Worker = WebWorker;
globalThis.postMessage = data => parentPort.postMessage(data);
globalThis.onmessage = null;
const early = [];
parentPort.on('message', data => (globalThis.onmessage ? globalThis.onmessage({ data }) : early.push(data)));
await import(workerData.url);
for (const data of early.splice(0)) globalThis.onmessage({ data });
