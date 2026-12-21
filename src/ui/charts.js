// "My charts": view and edit the open-raise charts that the trainer and hand review use.
import { RFI_POSITIONS, chartText, chartWeights, isCustom, setChart, resetCharts, onChartsChange } from '../open-charts.js';
import { $, $$, pct, miniGrid, editRange, combosOf } from './common.js';

export function initCharts() {
  $('#chReset').onclick = resetCharts;
  onChartsChange(draw);
  draw();
}
function draw() {
  $('#chList').innerHTML = RFI_POSITIONS.map(p => `<button type="button" class="chart" data-pos="${p}">
    <div class="row between"><b>${p}</b><span class="mute small">${pct(combosOf(chartWeights(p)) / 1326, 1)} of hands</span></div>
    <div class="g"></div>${isCustom(p) ? '<span class="tag">Edited</span>' : ''}</button>`).join('');
  $$('#chList .chart').forEach(el => {
    const p = el.dataset.pos;
    miniGrid(el.querySelector('.g'), chartWeights(p));
    el.onclick = () => editRange(`${p} open-raise chart`, chartText(p), t => setChart(p, t));
  });
}
