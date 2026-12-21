// Open-raise (raise first in) charts for 6-max cash, 100bb, ~2.5bb opens.
// The defaults are simplified approximations of typical solver output, not solved here.
// The player's own edits are kept in their private storage and used by the trainer and hand review.
import { parseRange, classWeights } from './engine/poker.js';
import { local, loadPrefs, savePrefs } from './storage.js';

export const RFI_POSITIONS = ['UTG', 'HJ', 'CO', 'BTN', 'SB'];
export const DEFAULT_RFI = {
  UTG: '22+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, ATo+, KJo+',
  HJ: '22+, A2s+, K7s+, Q9s+, J9s+, T8s+, 97s+, 87s, 76s, 65s, 54s, ATo+, KJo+, QJo',
  CO: '22+, A2s+, K4s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, A8o+, KTo+, QTo+, JTo',
  BTN: '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o',
  SB: '22+, A2s+, K2s+, Q5s+, J7s+, T7s+, 96s+, 86s+, 75s+, 64s+, 54s, A4o+, K9o+, Q9o+, J9o+, T9o',
};

let texts = { ...DEFAULT_RFI, ...local.get('rfi', {}) };
let weights = {};
const listeners = [];
function rebuild() {
  for (const p of RFI_POSITIONS) {
    try { weights[p] = classWeights(parseRange(texts[p])); }
    catch { texts[p] = DEFAULT_RFI[p]; weights[p] = classWeights(parseRange(DEFAULT_RFI[p])); }
  }
}
rebuild();

export const chartText = p => texts[p];
export const chartWeights = p => weights[p];
export const isCustom = p => texts[p] !== DEFAULT_RFI[p];
export const onChartsChange = f => listeners.push(f);
function changed() { rebuild(); listeners.forEach(f => f()); }

export function setChart(p, text) {
  texts[p] = text;
  const custom = Object.fromEntries(RFI_POSITIONS.filter(isCustom).map(q => [q, texts[q]]));
  local.set('rfi', custom);
  savePrefs({ rfi: custom });
  changed();
}
export function resetCharts() {
  texts = { ...DEFAULT_RFI };
  local.set('rfi', {});
  savePrefs({ rfi: {} });
  changed();
}
// Pick up charts saved on another device
export async function syncCharts() {
  const p = await loadPrefs();
  if (p && p.rfi && typeof p.rfi === 'object') {
    texts = { ...DEFAULT_RFI, ...p.rfi };
    local.set('rfi', p.rfi);
    changed();
  }
}

// Map any table position onto the chart used to judge a first-in open
export function chartFor(pos) {
  if (RFI_POSITIONS.includes(pos)) return pos;
  if (pos === 'LJ' || /^UTG/.test(pos)) return 'UTG';
  return null;
}
