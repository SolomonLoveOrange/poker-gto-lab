// Shared test helpers: load the data files the browser would fetch.
import { readFileSync } from 'node:fs';
import { setEquityTable, ready } from '../src/engine/pushfold.js';

const root = new URL('..', import.meta.url);
export const readData = name => readFileSync(new URL(name, root), 'utf8');

export function loadEquityTable() {
  if (!ready()) setEquityTable(JSON.parse(readData('data/equity169.json')));
}

// Share of each action across a report's hands, weighted by how often each hand gets there.
export function actionMix(rep, hands = rep.hands) {
  const tot = rep.actions.map(() => 0);
  let W = 0;
  for (const h of hands) { h.strat.forEach((x, a) => (tot[a] += x * h.weight)); W += h.weight; }
  return tot.map(x => x / W);
}
