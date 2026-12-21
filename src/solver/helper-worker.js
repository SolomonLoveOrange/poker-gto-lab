// A helper thread: holds part of the turn/river tree and solves its share on request.
import { HelperCore } from './coordinator.js';
const core = new HelperCore();
onmessage = e => {
  const { rid, cmd, ...rest } = e.data;
  try {
    const res = core[cmd]({ cmd, ...rest });
    postMessage({ rid, ok: true, res });
  } catch (err) {
    postMessage({ rid, ok: false, error: err instanceof RangeError ? 'OOM' : (err?.message || String(err)) });
  }
};
