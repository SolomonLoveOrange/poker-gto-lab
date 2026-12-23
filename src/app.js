// Entry point: navigation between tools, the home page, and start-up (loads the equity table, then the tools that need it).
import { CLASS_SIZE } from './engine/poker.js';
import { setEquityTable, equity, solvePushFold } from './engine/pushfold.js';
import { $, $$, esc, cardHTML, miniGrid, setHandOrder, setRangePresets, pct } from './ui/common.js';
import { initSolver, solverInputs, openSpot, listSpots } from './ui/solver.js';
import { initPushFold, pushfoldState } from './ui/pushfold.js';
import { initTrainer, trainerScore } from './ui/trainer.js';
import { initCharts } from './ui/charts.js';
import { initAnalyzer } from './ui/analyzer.js';
import { initPreflop } from './ui/preflop.js';
import { initTable } from './ui/table.js';
import { initEquity } from './ui/equity.js';
import { initPractice } from './ui/practice.js';
import { RFI_POSITIONS, chartText, chartWeights, syncCharts } from './open-charts.js';

const VIEWS = ['home', 'preflop', 'solver', 'practice', 'pushfold', 'equity', 'trainer', 'charts', 'review'];
function route() {
  let v = location.hash.slice(1);
  if (v === 'analyzer') v = 'review';
  if (!VIEWS.includes(v)) v = 'home';
  for (const id of VIEWS) $('#v-' + id).hidden = id !== v;
  $$('.nav a').forEach(a => { if (a.getAttribute('href') === '#' + v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (v === 'home') renderHome();
  scrollTo(0, 0);
}
addEventListener('hashchange', route);

const TOOLS = [
  { id: 'solver', title: 'Postflop solver', text: 'Solve any flop, turn or river spot and see how every hand should play.' },
  { id: 'preflop', title: 'Preflop', text: 'Go round the table seat by seat and see how every hand should play.' },
  { id: 'practice', title: 'Practice', text: 'Play spots against the solver and see the EV cost of each decision.' },
  { id: 'pushfold', title: 'Push/fold', text: 'Short-stack shove and call ranges, with ICM for tournaments.' },
  { id: 'equity', title: 'Equity', text: 'Hand or range against hand or range on any board.' },
  { id: 'trainer', title: 'Trainer', text: 'Quick drills on opens, shoves and ICM spots.' },
  { id: 'review', title: 'Hand review', text: 'Load your hand histories, find leaks, replay and solve hands.' },
  { id: 'charts', title: 'My charts', text: 'Your open-raise ranges, used across the app.' },
];
let eqReady = false;
async function renderHome() {
  $('#homeTools').innerHTML = TOOLS.map(t => `<a class="tool" href="#${t.id}"><div class="art" data-art="${t.id}"></div><div><h2>${t.title}</h2><p>${t.text}</p></div></a>`).join('');
  $('[data-art="solver"]').innerHTML = ['Kh', '7d', '2c'].map(c => cardHTML(c, 'sm')).join('');
  $('[data-art="preflop"]').innerHTML = cardHTML('Qs', 'sm') + cardHTML('Js', 'sm') + '<span style="margin-left:6px;font-weight:800;color:var(--accent)">3B</span>';
  $('[data-art="practice"]').innerHTML = '<span style="font-size:30px;font-weight:800;color:var(--accent)">0.12</span><span class="mute small" style="display:block">bb lost</span>';
  $('[data-art="equity"]').innerHTML = '<div class="stackbar" style="height:14px;width:90px"><span style="width:64%;background:var(--accent)"></span><span style="width:36%;background:var(--fold)"></span></div><span class="mute small">64% vs 36%</span>';
  $('[data-art="trainer"]').innerHTML = cardHTML('As', 'sm') + cardHTML('Kh', 'sm');
  $('[data-art="review"]').innerHTML = `<svg viewBox="0 0 96 60" width="96" aria-hidden="true"><ellipse cx="48" cy="30" rx="34" ry="18" fill="#0f3d31" stroke="#2a6b58"/>${[0, 1, 2, 3, 4, 5].map(k => { const t = Math.PI / 2 + k * Math.PI / 3; return `<circle cx="${48 + 42 * Math.cos(t)}" cy="${30 + 25 * Math.sin(t)}" r="5" fill="${k ? '#3a4452' : '#e5484d'}"/>`; }).join('')}</svg>`;
  const g = document.createElement('div'); $('[data-art="charts"]').append(g); miniGrid(g, chartWeights('BTN'));
  if (eqReady) { const p = document.createElement('div'); $('[data-art="pushfold"]').append(p); miniGrid(p, solvePushFold(10, 0).push); }
  const sc = trainerScore?.() || { n: 0 };
  const { spots } = await listSpots();
  $('#homeCont').innerHTML = `
    <div class="panel"><h2>Saved spots</h2>${spots.length ? `<ul>${spots.slice(0, 5).map((s, i) => `<li><button type="button" data-spot="${i}"><span>${esc(s.name || 'Spot')}</span><span class="mute small">${esc((s.board || []).join(' '))}</span></button></li>`).join('')}</ul>` : '<p class="mute small">Solve a spot and press "Save this spot" to keep it here.</p>'}</div>
    <div class="panel"><h2>Trainer</h2>${sc.n ? `<p class="mute" style="margin:8px 0 0">${sc.n} hands drilled · <b style="color:var(--ink)">${pct(sc.ok / sc.n, 0)}</b> correct · streak ${sc.streak}</p>` : '<p class="mute small">No drills yet. Ten hands take about a minute.</p>'}</div>`;
  $$('[data-spot]').forEach(b => b.onclick = () => openSpot(spots[+b.dataset.spot]));
}

function boot(data = {}) {
  route();
  setRangePresets(() => RFI_POSITIONS.map(p => ({ name: `${p} open chart`, text: chartText(p) })));
  initSolver(data.sv);
  initCharts();
  initAnalyzer();
  initEquity();
  initPractice();
  initTable();
  window.claude?.hot?.snapshot?.(() => ({ sv: solverInputs(), pf: eqReady ? pushfoldState() : data.pf }));
  fetch('data/equity169.json').then(r => r.json()).then(flat => {
    setEquityTable(flat);
    const strength = Array.from({ length: 169 }, (_, a) => { let s = 0; for (let b = 0; b < 169; b++) s += equity(a, b) * CLASS_SIZE[b]; return s; });
    setHandOrder([...strength.keys()].sort((a, b) => strength[b] - strength[a]));
    eqReady = true;
    initPushFold(data.pf);
    initTrainer();
    initPreflop();
    if (!$('#v-home').hidden) renderHome();
  }).catch(() => { $('#pfPush').textContent = 'Could not load the preflop equity table.'; });
  syncCharts();
}
const hot = window.claude?.hot;
if (hot?.ready) hot.ready(d => boot(d || {})); else boot(hot?.data ?? {});
