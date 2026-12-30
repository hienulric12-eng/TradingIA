'use strict';
const E = Engine, $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k, d) { try { const v = localStorage.getItem('tia.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tia.' + k, JSON.stringify(v)); return true; } catch { toast('Stockage plein : exportez une sauvegarde.'); return false; } } };

const SYMS = { frxXAUUSD: 'XAUUSD', frxEURUSD: 'EURUSD', frxGBPUSD: 'GBPUSD', frxUSDJPY: 'USDJPY', frxGBPJPY: 'GBPJPY', frxAUDUSD: 'AUDUSD', OTC_DJI: 'US30', OTC_NDX: 'NAS100', OTC_SPC: 'SPX500', cryBTCUSD: 'BTCUSD' };
const TFS = { M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400, W1: 604800 };
const HIGHER = { M1: 'M15', M5: 'H1', M15: 'H1', M30: 'H4', H1: 'H4', H4: 'D1', D1: 'W1' };
const WEIGHT = { W1: 2, D1: 3, H4: 3, H1: 2, M30: 1, M15: 1, M5: .5, M1: .25 };
const S = Object.assign({ symbol: 'frxXAUUSD', tf: 'M15', strat: 'repli', balance: 10, riskPct: 2, dailyPct: 6, maxTrades: 2, leverage: 500, watch: Object.keys(SYMS), spread: {}, contract: {}, minLot: {}, newsAt: '', rr: 2, minScore: 0 }, store.get('settings', {}));
const save = () => store.set('settings', S);
const VERSION = '3.0', cache = {}; /* données conservées séparément par instrument */
const FIRST = ['frxXAUUSD', 'OTC_NDX', 'OTC_DJI', 'OTC_SPC', 'frxEURUSD', 'frxGBPUSD', 'frxUSDJPY', 'cryBTCUSD'];
const ALT = { OTC_DJI: /wall street|US ?30/i, OTC_NDX: /tech ?100|nasdaq/i, OTC_SPC: /US ?500|S&P/i, cryBTCUSD: /BTC/i };
function resolveSymbols() { if (!catalog.length) return; for (const [id, re] of Object.entries(ALT)) { if (catalog.some(c => c.s === id)) continue; const m = catalog.find(c => re.test(c.n)); if (!m) continue;
  SYMS[m.s] = SYMS[id]; delete SYMS[id]; FIRST[FIRST.indexOf(id)] = m.s; S.watch = S.watch.map(w => w === id ? m.s : w); if (S.symbol === id) S.symbol = m.s; save(); } }
const info = s => catalog.find(c => c.s === s);
const isClosed = s => { const c = info(s); return !!c && !c.open; };
const contractOf = s => S.contract[s] ?? (s === 'frxXAUUSD' ? 100 : s.startsWith('frx') ? 100000 : 1);
const minLotOf = s => S.minLot[s] ?? 0.01;
const spreadOf = s => S.spread[s] ?? (s === 'frxXAUUSD' ? 0.3 : s.endsWith('JPY') ? 0.02 : s.startsWith('frx') ? 0.00015 : s === 'cryBTCUSD' ? 30 : 3);
const name = s => SYMS[s] || (catalog.find(c => c.s === s) || {}).n || s;

let raw = {}, ana = {}, price = null, liveSpread = null, lastTick = 0, pip = 2, catalog = [], usdjpy = null, view = 'chart', loading = false, gen = 0, lastError = '', bt = null;
const fmt = (v, d = pip) => v === null || v === undefined || !isFinite(v) ? '—' : v.toFixed(d);
const money = v => v === null || !isFinite(v) ? '—' : v.toFixed(2) + ' $';
const when = t => new Date(t * 1000).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const cls = d => d > 0 ? 'up' : d < 0 ? 'dn' : 'mu';
const now = () => Math.floor(Date.now() / 1000);

/* ---------- Connexion Deriv (flux public, sans clé) ---------- */
const URL_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
let ws, reqId = 0, retry = 1000; const waiting = new Map();
function connect() {
  setStatus('Connexion…');
  ws = new WebSocket(URL_WS);
  ws.onopen = async () => { retry = 1000; lastError = ''; try { const r = await call({ active_symbols: 'brief' }); catalog = (r.active_symbols || []).map(a => ({ s: a.underlying_symbol || a.symbol, n: a.underlying_symbol_name || a.display_name, m: a.market, open: a.exchange_is_open !== 0 })).filter(a => a.m !== 'synthetic_index'); } catch {} resolveSymbols(); fillSelects(); loadSymbol(); dollar(); };
  ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch { return; }
    const w = waiting.get(m.req_id); if (w) { waiting.delete(m.req_id); clearTimeout(w.to); m.error ? w.no(new Error(m.error.message)) : w.ok(m); }
    if (m.msg_type === 'tick' && m.tick && m.tick.symbol === S.symbol) onTick(m.tick); };
  ws.onclose = () => { waiting.forEach(w => w.no(new Error('Connexion coupée'))); waiting.clear(); lastError = 'Connexion perdue, nouvelle tentative…'; setStatus(); setTimeout(connect, retry); retry = Math.min(retry * 2, 30000); };
}
function call(msg) { return new Promise((ok, no) => { if (!ws || ws.readyState !== 1) return no(new Error('Hors connexion')); const id = ++reqId;
  waiting.set(id, { ok, no, to: setTimeout(() => { waiting.delete(id); no(new Error('Pas de réponse du serveur')); }, 15000) }); ws.send(JSON.stringify({ ...msg, req_id: id })); }); }
async function candles(sym, sec, count = 1000, end = 'latest') {
  const r = await call({ ticks_history: sym, style: 'candles', granularity: sec, count, end: String(end), adjust_start_time: 1 });
  if (r.pip_size !== undefined) { if (cache[sym]) cache[sym].pip = r.pip_size; if (sym === S.symbol) pip = r.pip_size; }
  return (r.candles || []).map(c => ({ t: +c.epoch, o: +c.open, h: +c.high, l: +c.low, c: +c.close }));
}
async function loadSymbol() {
  const my = ++gen, sym = S.symbol, C = cache[sym] || (cache[sym] = { raw: {}, pip: 2 });
  raw = C.raw; pip = C.pip; loading = true; ana = {}; price = null; liveSpread = null; bt = null; lastTick = 0; lastError = '';
  if (Object.keys(raw).length) analyse(); /* affichage immédiat du cache ; signaux bloqués tant que rien n'est frais */
  render(); setStatus('Chargement…');
  const get = async tf => { try { const d = tf === 'W1' ? E.aggregateWeek(await candles(sym, 86400, 3000)) : await candles(sym, TFS[tf], tf === S.tf || tf === HIGHER[S.tf] ? 5000 : 1000);
    if (my === gen) C.raw[tf] = d; } catch (e) { if (my === gen) lastError = tf + ' : ' + e.message; } };
  try {
    await call({ forget_all: 'ticks' }).catch(() => {});
    await get(chartTf); if (my !== gen) return; paint();
    await Promise.all(Object.keys(TFS).filter(t => t !== chartTf).map(get)); if (my !== gen) return;
    const last = raw.M1 && raw.M1[raw.M1.length - 1]; if (last) { price = last.c; lastTick = last.t; }
    if (sym.endsWith('JPY')) { const u = await candles('frxUSDJPY', 60, 1); usdjpy = u.length ? u[0].c : null; }
    if (my !== gen) return; loading = false; analyse(); update();
    const r = await call({ ticks: sym, subscribe: 1 }).catch(e => { if (my === gen && !isClosed(sym)) lastError = e.message; }); if (my === gen && r && r.tick) onTick(r.tick);
  } catch (e) { if (my === gen) lastError = e.message; }
  if (my === gen) { loading = false; setStatus(); update(); }
}
/* Sur le graphique on ne reconstruit pas l'écran : le zoom et le doigt restent en place. */
function update() { if (view === 'chart' && $('#cv')) { under(); paint(); } else if (!['risk', 'journal', 'settings', 'diag', 'news', 'calendar', 'scan', 'results'].includes(view)) render(); }
let raf = 0; function paint() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }
function setTf(tf) {
  chartTf = tf; offset = 0;
  if (HIGHER[tf]) { S.tf = tf; save(); bt = null; fillSelects(); if (!loading) updateSignals(); deepen(tf); deepen(HIGHER[tf]); }
  render();
}
async function deepen(tf) { const sym = S.symbol, C = cache[sym]; if (!C || tf === 'W1' || !C.raw[tf] || C.raw[tf].length > 1000) return;
  try { const d = await candles(sym, TFS[tf], 5000); if (d.length > C.raw[tf].length) { C.raw[tf] = d; if (sym === S.symbol) { analyse(); update(); } } } catch {} }
function selectAsset(sym) { if (sym === S.symbol) return; S.symbol = sym; offset = 0; save(); fillSelects(); loadSymbol(); }
function onTick(t) {
  price = +t.quote; lastTick = +t.epoch; liveSpread = t.ask && t.bid ? t.ask - t.bid : null;
  let closed = false;
  for (const [tf, sec] of Object.entries(TFS)) { const d = raw[tf]; if (!d || !d.length || tf === 'W1') continue; const l = d[d.length - 1], b = lastTick - lastTick % sec;
    if (b > l.t) { d.push({ t: b, o: price, h: price, l: price, c: price }); closed = true; } else if (b === l.t) { l.h = Math.max(l.h, price); l.l = Math.min(l.l, price); l.c = price; } }
  if (closed && !loading) { analyse(true); update(); }
  setStatus(); watchPrice(); if (view === 'chart') { paint(); if (!loading) under(); }
}
const closedOf = tf => { const d = raw[tf] || [], sec = TFS[tf]; return d.filter(k => k.t + sec <= (lastTick || now())); };
function analyse(fresh) { ana = {}; for (const tf in TFS) { const d = closedOf(tf); if (d.length > 30) { const x = E.prepare(d); ana[tf] = { x, trend: E.trend(x) }; } } updateSignals(fresh); }

function setStatus(txt) {
  const age = lastTick ? now() - lastTick : null;
  $('#price').textContent = fmt(price);
  $('#status').textContent = txt || (isClosed(S.symbol) ? 'Marché fermé' + (lastTick ? ' · dernier : ' + when(lastTick) : '') : '') || lastError || (age === null ? 'Aucune donnée' : age > 90 ? '⚠ Dernier prix : ' + when(lastTick) + ' (marché fermé ou flux arrêté)' : 'Temps réel Deriv · ' + new Date(lastTick * 1000).toLocaleTimeString('fr-FR'));
}

/* ---------- Positions figées ---------- */
const posKey = () => [S.symbol, S.tf, S.strat].join('|');
const ready = () => !loading && !!ana[S.tf] && !!ana[HIGHER[S.tf]];
const openPos = () => store.get('positions', []).find(p => p.key === posKey() && !p.done);
const costs = (sym = S.symbol) => ({ strat: S.strat, spread: spreadOf(sym), slippage: spreadOf(sym) / 3, rr: S.rr, strict: true });
function history() {
  const x = ana[S.tf].x, h = HIGHER[S.tf], hx = ana[h].x;
  const key = [posKey(), S.rr, spreadOf(S.symbol), x.d.length, x.d.at(-1).t, hx.d.length].join();
  if (!bt || bt.key !== key) { const forming = (raw[S.tf] || []).find(k => k.t > x.d.at(-1).t);
    const sim = E.simulate(x, { x: hx, sec: TFS[h] }, TFS[S.tf], { ...costs(), nextOpen: forming?.o }); bt = { key, ...sim, v: E.validate(sim.trades) }; }
  return bt;
}
/* Raisons liées au marché, puis limites personnelles */
function marketBlock(p, c) {
  if (!c.fresh) return 'Données non actualisées (marché fermé ou connexion coupée) : aucune position.';
  if (S.newsAt && Math.abs(new Date(S.newsAt) - Date.now()) < 30 * 60000) return 'Annonce économique importante à moins de 30 minutes : rester dehors.';
  if (c.spread > 0.2 * p.risk) return 'Spread trop élevé par rapport au stop.';
  if ((c.price - p.sl) * p.dir <= 0) return 'Scénario invalidé : le prix a déjà atteint le stop.';
  if ((c.price - p.entry) * p.dir >= (c.late ?? 0.5) * p.risk) return 'Entrée trop tardive : le prix est déjà parti.';
  return null;
}
const idea = () => { const g = current(); if (g.status === 'open') return g.pos; const q = quick(); return q.status === 'none' ? null : { ...q, tp: q.tp2 }; };
function day() { const k = new Date().toDateString(), j = store.get('journal', []).filter(t => new Date(t.date).toDateString() === k); return { count: j.length, pnl: j.reduce((s, t) => s + (+t.pnl || 0), 0) }; }
function limits() {
  const d = day(); if (d.pnl <= -S.balance * S.dailyPct / 100) return 'Limite de perte du jour atteinte : arrêter pour aujourd’hui.';
  if (d.count >= S.maxTrades) return 'Nombre maximal de trades du jour atteint.';
  return null;
}
const liveCtx = late => ({ price, fresh: now() - lastTick <= 300, spread: liveSpread ?? spreadOf(S.symbol), late });
const blocker = (p, late = 0.5) => marketBlock(p, liveCtx(late)) || limits();
function current() {
  const pos = openPos(); if (pos) return { status: 'open', pos };
  const none = (reason, extra) => ({ status: 'none', reason, ...extra });
  if (!ready()) return none('Données en cours de chargement ou insuffisantes.');
  const x = ana[S.tf].x, h = HIGHER[S.tf], b = history();
  if (b.open) {
    const past = store.get('positions', []).some(p => p.key === posKey() && p.t >= b.open.t);
    if (!past) return none(!b.v.ok ? 'Configuration détectée, mais stratégie non validée sur ' + name(S.symbol) + ' ' + S.tf + ' : ' + b.v.reason + '.' : blocker(b.open) || 'Position en cours de publication.');
  }
  const g = E.evaluate(x, x.d.length - 1, { x: ana[h].x, sec: TFS[h] }, TFS[S.tf], S.strat);
  if (g.status === 'pending') { const f = E.filter(x, x.d.length - 1, g); return none(f.length ? 'Filtre strict : ' + f.join(', ') + '.' : 'Configuration en préparation : attendre ' + g.waitFor + '.', { pending: f.length ? null : g }); }
  return none(g.status === 'none' ? g.reason : 'Pas de nouvelle entrée pour le moment : attendre la prochaine configuration.');
}
/* Signal rapide (comme en v2.0) : sans filtre ni validation, avec un score de qualité */
function rawQuick() {
  if (!ready()) return { status: 'none', reason: 'Données en cours de chargement ou insuffisantes.' };
  const x = ana[S.tf].x, h = HIGHER[S.tf], i = x.d.length - 1, hh = { x: ana[h].x, sec: TFS[h] };
  const g = E.evaluate(x, i, hh, TFS[S.tf], S.strat);
  return g.status === 'none' ? g : { ...g, q: E.quality(x, i, hh, TFS[S.tf], g) };
}
function quick() {
  const g = rawQuick(); if (g.status === 'none') return g;
  const block = blocker(g, 1); if (block) return { status: 'none', reason: block };
  return g.q.score < S.minScore ? { status: 'none', reason: 'Signal écarté par le mode précis : score ' + g.q.score + '/' + g.q.max + '.' } : g;
}
let qs = null;
function quickStats() {
  const x = ana[S.tf].x, key = [posKey(), S.rr, spreadOf(S.symbol), x.d.length, x.d.at(-1).t].join();
  if (!qs || qs.key !== key) qs = { key, trades: runBacktest(S.strat, false).trades };
  return qs.trades;
}
const tiles = (entry, sl, tp, label = 'Objectif') => `<div class="tiles"><div><small>Entrée</small><b>${entry}</b></div><div class="t-sl"><small>Stop Loss</small><b>${sl}</b></div><div class="t-tp"><small>${label}</small><b>${tp}</b></div></div>`;
const meter = q => `<div class="meter" role="img" aria-label="Qualité ${q.score} sur ${q.max}">${Array.from({ length: q.max }, (_, i) => `<i class="${i < q.score ? (q.score >= 5 ? 'hi' : 'mid') : ''}"></i>`).join('')}<span>Qualité ${q.score}/${q.max}</span></div>`;
const modeChips = () => `<div class="chips">${[[0, 'Tous les signaux'], [5, 'Mode précis (5/7 et plus)']].map(m => `<button data-min="${m[0]}" class="${+S.minScore === m[0] ? 'on' : ''}">${m[1]}</button>`).join('')}</div>`;
function quickCard() {
  const g = quick();
  if (g.status === 'none') return modeChips() + card('Signal rapide ' + S.tf, `<b class="ac">NO TRADE</b> · ${esc(g.reason)}`, 'warn');
  const all = quickStats(), same = all.filter(t => (t.q >= 5) === (g.q.score >= 5)), m = E.metrics(same), q = size({ ...g, tp: g.tp2 }), buy = g.dir > 0;
  return modeChips() + card((g.status === 'confirmed' ? 'Signal rapide confirmé ' : 'Signal rapide à anticiper ') + S.tf, `<div class="big ${cls(g.dir)}">${buy ? 'BUY ▲' : 'SELL ▼'}</div>${meter(g.q)}
    ${g.waitFor ? `<p class="ac">Attendre ${g.waitFor}.</p>` : ''}${tiles(fmt(g.entry), fmt(g.sl), fmt(g.tp2), 'TP2')}${rowsHtml([['TP1', fmt(g.tp1)], ['TP3', fmt(g.tp3)]])}
    ${q && !q.ok ? `<p class="dn sm"><b>Trop gros pour ${esc(S.balance)} $ :</b> le lot minimum risque ${money(q.loss)} (${q.lossPct.toFixed(0)} % du compte).</p>` : q ? `<p class="sm">Lot maximal : <b>${q.lot}</b> · perte au SL ${money(q.loss)}</p>` : ''}
    <p class="sm mu">${g.q.checks.map(c => (c[1] ? '✓ ' : '✗ ') + c[0]).join(' · ')}</p>
    <p class="sm ac">Non validé : plus risqué qu’une position validée.</p><p class="sm mu">Passé, signaux de qualité ${g.q.score >= 5 ? '5 à 7' : '0 à 4'} : ${m.n ? pct(m.winRate) + ' de gains sur ' + m.n + ' trades, ' + m.exp.toFixed(2) + ' R par trade en moyenne' : 'aucun trade à mesurer'}.</p>`, buy ? 'good' : 'bad');
}

/* ---------- Résultats réels : chaque signal vu est noté ---------- */
function record(kind, sym, tf, g, nextOpen, q, dp) {
  const list = store.get('track', []), key = [sym, tf, S.strat, kind].join('|');
  if (list.some(p => p.key === key && (!p.done || p.t >= g.t))) return false;
  const s = g.dir, cost = spreadOf(sym) * 4 / 3; let p;
  if (kind === 'valide') p = { entry: g.entry, sl: g.sl, tp: g.tp, rr: g.rr, risk: g.risk };
  else {
    const base = kind === 'anticipe' ? g.entry : nextOpen; if (base === undefined || base === null) return false;
    const entry = base + s * cost, risk = (entry - g.sl) * s; if (!(risk > 0)) return false;
    p = { entry, sl: g.sl, tp: entry + s * S.rr * risk, rr: S.rr, risk, ...(kind === 'anticipe' ? { pending: true, trig: g.entry } : {}) };
  }
  list.unshift({ ...p, key, kind, sym, tf, strat: S.strat, t: g.t, dir: s, q, pip: dp, done: false });
  return store.set('track', list.slice(0, 500));
}
function followTrack(sym, tf, d, final) {
  const list = store.get('track', []); let changed = false;
  for (const p of list) {
    if (p.done || p.sym !== sym || p.tf !== tf || !d || !d.length) continue;
    if (d[0].t > p.t) { if (final) { Object.assign(p, { done: true, result: 'Inconnu', r: null }); changed = true; } continue; }
    const f = E.track(p, d); if (f.done) { Object.assign(p, { done: true, result: f.result, r: f.r }); changed = true; }
  }
  if (changed) store.set('track', list);
}
function updatePositions() {
  if (!loading) for (const tf in raw) followTrack(S.symbol, tf, raw[tf]);
  const list = store.get('positions', []); let changed = false;
  for (const p of list) {
    if (p.done || p.sym !== S.symbol) continue; const d = raw[p.tf]; if (!d || !d.length || loading) continue;
    if (d[0].t > p.t) { p.done = true; p.result = 'Inconnu'; p.r = null; changed = true; continue; } /* trop ancienne pour les bougies chargées */
    const f = E.follow(p, d);
    if (f.hit1 && !p.hit1) { p.hit1 = true; changed = true; if (!f.done) alertOnce(p.id + 'tp1', name(p.sym) + ' : 1R atteint'); }
    if (f.done) { Object.assign(p, { done: true, result: f.result, r: f.r }); changed = true; alertOnce(p.id + 'end', name(p.sym) + ' : position terminée (' + f.result + ')'); }
  }
  if (changed) store.set('positions', list);
}
function publish() {
  if (!ready() || openPos()) return;
  const b = history(), o = b.open; if (!o || !b.v.ok || blocker(o) || E.follow(o, raw[S.tf]).done) return;
  const list = store.get('positions', []), id = posKey() + '|' + o.t;
  if (list.some(p => p.key === posKey() && p.t >= o.t)) return; /* une position terminée ne réapparaît pas */
  list.unshift({ ...o, id, key: posKey(), sym: S.symbol, tf: S.tf, strat: S.strat, pip, done: false,
    stats: { n: b.v.m.n, win: b.v.m.winRate, ci: b.v.ci, exp: b.v.m.exp } });
  record('valide', S.symbol, S.tf, o, null, null, pip);
  if (store.set('positions', list.slice(0, 200))) alertOnce(id, name(S.symbol) + ' : position ' + (o.dir > 0 ? 'BUY' : 'SELL') + ' (' + S.tf + ')');
}
function updateSignals(fresh) {
  const x = ana[S.tf] && ana[S.tf].x; if (!x) return;
  updatePositions(); publish();
  const r = rawQuick();
  if (r.status !== 'none' && !marketBlock(r, liveCtx(1))) { const forming = (raw[S.tf] || []).find(k => k.t > r.t);
    record(r.status === 'confirmed' ? 'confirme' : 'anticipe', S.symbol, S.tf, r, forming?.o ?? price, r.q.score, pip); }
  const q = quick(); if (q.status === 'confirmed') alertOnce('q|' + posKey() + '|' + q.t, name(S.symbol) + ' : signal rapide ' + (q.dir > 0 ? 'BUY' : 'SELL') + ' (' + S.tf + ', non validé)');
  if (!fresh) return; /* pas d'alerte de marché au simple changement d'actif ou d'unité */
  const i = x.d.length - 1, key = S.symbol + S.tf + x.d[i].t, ev = x.st.events.find(e => e.i === i), sw = x.st.sweeps.find(e => e.i === i);
  if (ev) alertOnce(key + 'ev', name(S.symbol) + ' ' + S.tf + ' : cassure de structure ' + ev.type + (ev.dir > 0 ? ' haussière' : ' baissière'));
  if (sw) alertOnce(key + 'sw', name(S.symbol) + ' ' + S.tf + ' : balayage de liquidité ' + sw.side);
  if (x.d[i].h - x.d[i].l > 2.5 * x.atr[i]) alertOnce(key + 'vol', name(S.symbol) + ' : forte volatilité');
  const prev = E.trend(x, i - 1).dir, cur = E.trend(x, i).dir; if (prev !== cur) alertOnce(key + 'tr', name(S.symbol) + ' ' + S.tf + ' : changement de tendance');
}
/* à chaque nouveau prix : clôturer une position dont le SL ou le TP vient d'être touché */
function watchPrice() {
  const q = quick(); if (q.status === 'pending' && Math.abs(price - q.entry) < 0.3 * q.atr) alertOnce('near|' + posKey() + '|' + q.t, name(S.symbol) + ' : le prix approche de la zone d’entrée');
  const p = openPos(); if (p && !loading && ((price - p.sl) * p.dir <= 0 || (price - p.tp) * p.dir >= 0 || (!p.hit1 && (price - p.tp1) * p.dir >= 0))) updatePositions();
}
function alertOnce(key, text) {
  const seen = store.get('alerts', []); if (seen.includes(key)) return; seen.push(key); store.set('alerts', seen.slice(-300)); toast(text);
  if ('Notification' in window && Notification.permission === 'granted') navigator.serviceWorker?.ready.then(r => r.showNotification(text)).catch(() => {});
}
let tt; function toast(t) { const e = $('#toast'); e.textContent = t; e.style.display = 'block'; clearTimeout(tt); tt = setTimeout(() => e.style.display = 'none', 5000); }

function runBacktest(strat = S.strat, strict = true) {
  const h = HIGHER[S.tf]; if (!ana[S.tf] || !h || !ana[h]) return null;
  const trades = E.backtest(ana[S.tf].x, { x: ana[h].x, sec: TFS[h] }, TFS[S.tf], { ...costs(), strat, strict });
  return { trades, m: E.metrics(trades), v: E.validate(trades) };
}
const pct = v => Math.round(v * 100) + ' %';
const statText = st => 'sur ' + st.n + ' trades passés, ' + pct(st.win) + ' ont fini en gain (fourchette probable ' + pct(st.ci[0]) + '–' + pct(st.ci[1]) + '). Gain moyen par trade : ' + st.exp.toFixed(2) + ' R, coûts inclus.';
const convOf = () => S.symbol.endsWith('JPY') ? (usdjpy ? 1 / usdjpy : NaN) : 1;
const size = g => E.position({ balance: +S.balance, riskPct: +S.riskPct, entry: g.entry, sl: g.sl, tp: g.tp, contract: contractOf(S.symbol), conv: convOf(), minLot: minLotOf(S.symbol), leverage: +S.leverage });

const posTiles = p => tiles(fmt(p.entry), fmt(p.sl), fmt(p.tp), 'TP (' + p.rr + 'R)');
const posRows = p => [['Entrée (coûts estimés inclus)', fmt(p.entry)], ['Stop Loss', fmt(p.sl)], ['Repère 1R', fmt(p.tp1)], ['Objectif TP (' + p.rr + 'R)', fmt(p.tp)]];
const signalCard = () => validCard() + quickCard();
function validCard() {
  const g = current();
  if (g.status === 'none') return `<div class="card warn"><h2>Position validée ${S.tf} · ${E.STRATEGIES[S.strat]}</h2><div class="big ac">NO TRADE</div><p>${esc(g.reason)}</p></div>`;
  const p = g.pos, q = size(p), buy = p.dir > 0;
  const rows = [['Actif', name(S.symbol)], ['Prix actuel', fmt(price)], ...posRows(p), ['Signal donné à la clôture de', when(p.t)]];
  const risk = !q ? '' : q.ok ? `<p>Lot maximal : <b>${q.lot}</b> · perte au SL ${money(q.loss)} · gain au TP ${money(q.gain)}</p>` : `<p class="dn"><b>Ne pas prendre ce trade avec ${esc(S.balance)} $.</b> Le lot minimum ${minLotOf(S.symbol)} risque ${money(q.loss)} (${q.lossPct.toFixed(0)} % du compte). Solde nécessaire à ${esc(S.riskPct)} % : ${money(q.minBalance)}.</p>`;
  const late = price !== null && (price - p.entry) * p.dir > 0.5 * p.risk ? '<p class="ac">Le prix est déjà parti : ne pas entrer maintenant.</p>' : '';
  return `<div class="card ${q && q.ok ? (buy ? 'good' : 'bad') : 'warn'}"><h2>Position validée ${p.tf}</h2><div class="big ${cls(p.dir)}">${buy ? 'BUY ▲' : 'SELL ▼'}</div>
  ${late}${rows.map(r => `<div class="row"><span>${r[0]}</span><span>${r[1]}</span></div>`).join('')}${risk}
  <p class="sm"><b>Résultats passés :</b> ${statText(p.stats)}</p><p class="sm"><b>Raisons :</b> ${p.why.map(esc).join(' · ')}</p><p class="sm"><b>Les niveaux ne changent plus.</b> La position se ferme au SL, au TP ou après 96 bougies.</p><p class="sm ac">Elle peut perdre : aucune position n’est garantie.</p><p class="sm mu">Prix du flux Deriv : vérifiez le prix et le spread dans MT5 avant toute entrée.</p></div>`;
}
const dur = s => s < 3600 ? Math.round(s / 60) + ' min' : s < 86400 ? (s / 3600).toFixed(1) + ' h' : (s / 86400).toFixed(1) + ' j';

/* ---------- Scanner : tous les actifs suivis ---------- */
let scan = { tf: null, at: 0, rows: {}, busy: false, gen: 0 };
async function fetchTf(sym, tf, count) { return tf === 'W1' ? E.aggregateWeek(await candles(sym, 86400, 3000)) : await candles(sym, TFS[tf], count); }
async function scanOne(sym, tf) {
  const h = HIGHER[tf], sec = TFS[tf], C = cache[sym] || (cache[sym] = { raw: {}, pip: 2 });
  const d = await fetchTf(sym, tf, 5000), hd = await fetchTf(sym, h, 5000), last = d.at(-1);
  if (!last) return { sym, state: 'Aucune donnée', rank: 9 };
  const closed = d.filter(k => k.t + sec <= now()), hclosed = hd.filter(k => k.t + TFS[h] <= now());
  if (closed.length < 260 || hclosed.length < 60) return { sym, state: 'Historique insuffisant', rank: 9 };
  const x = E.prepare(closed), hh = { x: E.prepare(hclosed), sec: TFS[h] }, i = x.d.length - 1;
  const fresh = now() - last.t < sec + 300, ctx = late => ({ price: last.c, fresh, spread: spreadOf(sym), late });
  const forming = d.find(k => k.t > x.d[i].t), sim = E.simulate(x, hh, sec, { ...costs(sym), nextOpen: forming?.o }), v = E.validate(sim.trades);
  followTrack(sym, tf, d);
  const row = { sym, price: last.c, pip: C.pip, trend: E.trend(x), fresh, rank: 5, state: fresh ? 'Aucune configuration' : 'Marché fermé ou prix ancien' };
  const g = E.evaluate(x, i, hh, sec, S.strat);
  if (g.status !== 'none') {
    const q = E.quality(x, i, hh, sec, g), why = marketBlock(g, ctx(1)) || limits();
    if (!marketBlock(g, ctx(1))) record(g.status === 'confirmed' ? 'confirme' : 'anticipe', sym, tf, g, forming?.o ?? last.c, q.score, C.pip);
    if (why) row.state = why;
    else if (q.score < S.minScore) row.state = 'Écarté par le mode précis (' + q.score + '/7)';
    else Object.assign(row, { sig: g, q, rank: g.status === 'confirmed' ? 2 : 3 });
  }
  const o = sim.open, pos = store.get('positions', []).find(p => p.key === [sym, tf, S.strat].join('|') && !p.done);
  if (pos && !E.follow(pos, d).done) { row.valid = pos; row.rank = 1; }
  else if (o && v.ok && !E.follow(o, d).done && !marketBlock(o, ctx(0.5)) && !limits()) { row.valid = o; row.rank = 1; record('valide', sym, tf, o, null, null, C.pip); }
  return row;
}
async function runScan() {
  const my = ++scan.gen, tf = scan.tf || S.tf; Object.assign(scan, { tf, rows: {}, busy: true, at: 0 });
  const show = () => { if (view === 'scan') render(); };
  show();
  for (const sym of [...S.watch]) {
    let row; try { row = await scanOne(sym, tf); } catch (e) { row = { sym, state: 'Erreur : ' + e.message, rank: 9 }; }
    if (my !== scan.gen) return; scan.rows[sym] = row; show(); await new Promise(r => setTimeout(r, 0));
  }
  scan.busy = false; scan.at = Date.now(); show();
  const found = Object.values(scan.rows).filter(r => r.valid || r.sig?.status === 'confirmed');
  if (found.length) alertOnce('scan' + tf + found.map(r => r.sym + (r.valid || r.sig).t).join(), 'Scanner ' + tf + ' : signal sur ' + found.map(r => name(r.sym)).join(', '));
}
function scanRow(r) {
  const s = r.valid || r.sig, label = r.valid ? 'Position validée' : r.sig ? (r.sig.status === 'confirmed' ? 'Confirmé' : 'À anticiper') : '';
  const f = v => fmt(v, r.pip);
  return `<button class="scan ${s ? (s.dir > 0 ? 'good' : 'bad') : ''}" data-open="${esc(r.sym)}"><span class="scan-top"><b>${esc(name(r.sym))}</b>${r.trend ? `<span class="${cls(r.trend.dir)} sm">${arrow(r.trend.dir)} ${r.trend.label}</span>` : ''}</span>
    ${s ? `<span class="scan-sig"><b class="${cls(s.dir)}">${s.dir > 0 ? 'BUY ▲' : 'SELL ▼'}</b><span class="tag">${label}</span>${r.q && !r.valid ? meter(r.q) : ''}</span><span class="sm mu">Entrée ${f(s.entry)} · SL ${f(s.sl)} · TP ${f(r.valid ? s.tp : s.tp2)}</span>` : `<span class="sm mu">${esc(r.state)}</span>`}</button>`;
}
const summary = a => { const d = a.filter(p => p.done && p.r !== null && p.r !== undefined), w = d.filter(p => p.r > 0).length, t = d.reduce((s, p) => s + p.r, 0); return { n: d.length, win: d.length ? w / d.length : 0, total: t, avg: d.length ? t / d.length : 0, open: a.filter(p => !p.done).length }; };
const KINDS = { valide: 'Position validée', confirme: 'Rapide confirmé', anticipe: 'Rapide à anticiper' };
const sumTable = (head, groups) => `<table><tr><th>${head}</th><th>Finis</th><th>Gagnés</th><th>Total</th></tr>${groups.map(([k, v]) => { const m = summary(v); return `<tr><td>${esc(k)}</td><td>${m.n}${m.open ? ` <span class="mu">+${m.open}</span>` : ''}</td><td>${m.n ? pct(m.win) : '—'}</td><td class="${cls(m.total)}">${m.n ? m.total.toFixed(1) + ' R' : '—'}</td></tr>`; }).join('')}</table>`;
let checking = false;
async function refreshTrack() {
  if (checking) return; checking = true; render();
  const pairs = [...new Set(store.get('track', []).filter(p => !p.done).map(p => p.sym + '|' + p.tf))];
  for (const k of pairs) { const [sym, tf] = k.split('|'); try {
    const oldest = Math.min(...store.get('track', []).filter(p => !p.done && p.sym === sym && p.tf === tf).map(p => p.t));
    let d = await fetchTf(sym, tf, 1000); if (d.length && d[0].t > oldest) d = await fetchTf(sym, tf, 5000); followTrack(sym, tf, d, true);
  } catch (e) { toast(name(sym) + ' : ' + e.message); } }
  checking = false; if (view === 'results') render();
}

/* ---------- Sessions ---------- */
const SESS = [['Sydney', 'Australia/Sydney', 7, 16], ['Tokyo', 'Asia/Tokyo', 9, 18], ['Londres', 'Europe/London', 8, 17], ['New York', 'America/New_York', 8, 17]];
function zoneParts(tz, date = new Date()) { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }).formatToParts(date).map(x => [x.type, x.value])); return p; }
function zoned(tz, hour) { const p = zoneParts(tz), offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(Date.now() / 60000) * 60000; return new Date(Date.UTC(p.year, p.month - 1, p.day, hour) - offset); }
function sessions() { return SESS.map(([n, tz, a, b]) => { const p = zoneParts(tz), we = p.weekday === 'Sat' || p.weekday === 'Sun'; return { n, open: zoned(tz, a), close: zoned(tz, b), active: !we && +p.hour >= a && +p.hour < b, local: String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0') }; }); }
const hm = d => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/* Force du dollar : variation D1 moyenne sur 4 paires (ce n'est pas le DXY) */
let usd = null;
async function dollar() { try { let s = 0; for (const [p, sign] of [['frxEURUSD', -1], ['frxGBPUSD', -1], ['frxAUDUSD', -1], ['frxUSDJPY', 1]]) { const d = await candles(p, 86400, 2); s += sign * (d.at(-1).c / d.at(-2).c - 1) * 100; } usd = s / 4; } catch { usd = null; } }

/* ---------- Écrans ---------- */
const rowsHtml = a => a.map(r => `<div class="row"><span>${r[0]}</span><span>${r[1]}</span></div>`).join('');
const card = (t, b, c = '') => `<div class="card ${c}"><h2>${t}</h2>${b}</div>`;
function mood() { let s = 0, w = 0; const f = []; for (const tf in ana) { const t = ana[tf].trend; if (!t.ok) continue; s += t.score * WEIGHT[tf]; w += WEIGHT[tf]; f.push(tf + ' ' + (t.score > 0 ? '+' : '') + t.score); } return w ? { v: s / w, label: E.sentiment(s / w), f } : null; }
const VIEWS = {
  scan() {
    const rows = Object.values(scan.rows).sort((a, b) => a.rank - b.rank || (b.q?.score || 0) - (a.q?.score || 0)), tf = scan.tf || S.tf;
    return `<div class="chips">${['M5', 'M15', 'M30', 'H1', 'H4'].map(t => `<button data-scantf="${t}" class="${t === tf ? 'on' : ''}">${t}</button>`).join('')}</div>${modeChips()}
    <button class="btn go" data-scan="1">${scan.busy ? 'Analyse… ' + rows.length + ' / ' + S.watch.length : 'Actualiser le scanner'}</button>
    <p class="sm mu">${scan.at ? 'Mis à jour à ' + new Date(scan.at).toLocaleTimeString('fr-FR') + '. ' : ''}Stratégie : ${E.STRATEGIES[S.strat]}. Touche un actif pour ouvrir son graphique.</p>${rows.map(scanRow).join('')}`;
  },
  results() {
    const l = store.get('track', []), order = ['valide', 'confirme', 'anticipe'];
    const uniq = [...l].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).filter((p, i, a) => a.findIndex(o => o.sym === p.sym && o.tf === p.tf && o.t === p.t && o.dir === p.dir) === i), all = summary(uniq);
    if (!l.length) return card('Résultats réels', '<p>Aucun signal noté pour le moment.</p><p class="sm mu">Ouvre le graphique ou le Scanner : chaque signal vu sera noté, puis marqué gagné ou perdu.</p>');
    const by = (key, src = l) => Object.entries(src.reduce((g, p) => ((g[key(p)] = g[key(p)] || []).push(p), g), {}));
    return `<button class="btn go" data-refresh="1">${checking ? 'Vérification…' : 'Vérifier les signaux en cours'}</button><p></p>`
      + card('Depuis le début', `<div class="tiles"><div><small>Terminés</small><b>${all.n}</b></div><div><small>Gagnés</small><b>${all.n ? pct(all.win) : '—'}</b></div><div class="${all.total >= 0 ? 't-tp' : 't-sl'}"><small>Total</small><b>${all.total.toFixed(1)} R</b></div></div><p class="sm mu">1 R = ce que tu risques sur un trade. ${all.open} en cours. Un même signal n’est compté qu’une fois.</p>${all.n < 30 ? '<p class="sm ac">Moins de 30 résultats : trop tôt pour conclure.</p>' : ''}`)
      + card('Par type de signal', sumTable('Type', by(p => KINDS[p.kind])))
      + card('Par qualité', sumTable('Score', by(p => p.q === null || p.q === undefined ? 'Validée' : p.q >= 5 ? '5 à 7' : '0 à 4')))
      + card('Par actif', sumTable('Actif', by(p => name(p.sym), uniq)))
      + card('Derniers signaux', `<table><tr><th>Actif / heure</th><th>Sens</th><th>Entrée</th><th>Résultat</th></tr>${l.slice(0, 40).map(p => `<tr><td>${esc(name(p.sym))} ${p.tf}<br><span class="mu sm">${when(p.t)} · ${KINDS[p.kind]}</span></td><td class="${cls(p.dir)}">${p.dir > 0 ? 'BUY' : 'SELL'}</td><td>${fmt(p.entry, p.pip)}</td><td class="${p.done && p.r !== null ? cls(p.r) : 'mu'}">${p.done ? p.result : 'En cours'}</td></tr>`).join('')}</table>`)
      + '<p class="sm mu">Seuls les signaux apparus pendant que l’application était ouverte sont notés. Coûts estimés inclus. Ce n’est pas le résultat de tes trades réels : note-les dans le Journal.</p>';
  },
  home() {
    const m = mood(), x = ana[S.tf]?.x, a = x ? x.atr.at(-1) : null, d = day(), active = sessions().filter(s => s.active).map(s => s.n);
    return signalCard() + card('Marché', rowsHtml([['Tendance ' + S.tf, ana[S.tf] ? `<span class="${cls(ana[S.tf].trend.dir)}">${ana[S.tf].trend.label}</span>` : '—'], ['Direction privilégiée', m ? (m.v > 1.5 ? '<span class="up">Achat</span>' : m.v < -1.5 ? '<span class="dn">Vente</span>' : 'Aucune') : '—'], ['Sentiment technique', m ? m.label : '—'], ['ATR ' + S.tf, fmt(a)], ['Volatilité', x ? (a > 1.3 * x.atr.slice(-200).reduce((s, v) => s + v, 0) / Math.min(200, x.atr.length) ? '<span class="ac">Élevée</span>' : 'Normale') : '—'], ['Spread', liveSpread ? fmt(liveSpread) : fmt(spreadOf(S.symbol)) + ' (saisi)'], ['Force du dollar (jour)', usd === null ? '—' : `<span class="${cls(usd)}">${usd > 0 ? '+' : ''}${usd.toFixed(2)} %</span>`], ['Sessions ouvertes', active.join(', ') || 'Aucune'], ['Prochaine annonce saisie', S.newsAt ? new Date(S.newsAt).toLocaleString('fr-FR') : 'Non renseignée']]) + (m ? `<p class="sm mu">Scores par unité (−5 à +5) : ${m.f.join(' · ')}</p>` : ''))
      + card('Mon risque du jour', rowsHtml([['Solde saisi', money(+S.balance)], ['Trades du jour', d.count + ' / ' + S.maxTrades], ['Résultat du jour', money(d.pnl)], ['Perte maximale du jour', money(S.balance * S.dailyPct / 100)]]));
  },
  chart() {
    const assets = [...FIRST.filter(a => S.watch.includes(a) || a === S.symbol), ...S.watch.filter(a => !FIRST.includes(a))];
    return `<div class="chips" id="assets">${assets.map(a => `<button data-asset="${esc(a)}" class="${a === S.symbol ? 'on' : ''}">${esc(name(a))}</button>`).join('')}</div><div class="chips" id="tfs">${Object.keys(TFS).map(t => `<button data-tf="${t}" class="${t === chartTf ? 'on' : ''}">${t}</button>`).join('')}</div>
    <canvas id="cv" aria-label="Graphique en chandeliers"></canvas><div class="chips" style="margin-top:8px"><button data-z="0.7">Zoom +</button><button data-z="1.4">Zoom −</button><button data-z="0">Présent</button></div><div id="under"></div>
    <div class="chips">${Object.entries(LAYERS).map(([k, v]) => `<button data-layer="${k}" class="${layers[k] ? 'on' : ''}">${v}</button>`).join('')}</div>
    <p class="sm mu">Cotations : Deriv uniquement · v${VERSION}. Petits triangles : signaux passés simulés (pleins = gagnants, vides = perdants).</p>`; },
  diag() { return card('Vérification des données sur ce téléphone', `<p class="sm">Teste chaque actif : bougies reçues et heure du dernier prix.</p><button class="btn go" id="check">Lancer la vérification</button><div id="diagOut"></div><p class="sm mu">Version ${VERSION} · écran ${innerWidth} × ${innerHeight}</p>`); },
  analysis() {
    const main = ana[HIGHER[S.tf]]?.trend.dir;
    const rows = Object.keys(TFS).reverse().map(tf => { const a = ana[tf]; if (!a) return `<tr><td>${tf}</td><td colspan="4" class="mu">indisponible</td></tr>`; const x = a.x, ev = x.st.events.at(-1); return `<tr><td>${tf}</td><td class="${cls(a.trend.dir)}">${a.trend.label}${main && a.trend.dir === -main ? ' ⚠' : ''}</td><td>${x.rsi.at(-1)?.toFixed(0) ?? '—'}</td><td>${x.adx.at(-1)?.toFixed(0) ?? '—'}</td><td>${ev ? ev.type + (ev.dir > 0 ? ' ▲' : ' ▼') : '—'}</td></tr>`; }).join('');
    const a = ana[S.tf]; let detail = '';
    if (a) { const x = a.x, i = x.d.length - 1, bb = E.bollinger(x.c)[i], p = E.pattern(x.d, i), pv = x.pv.slice(-6).map(v => v.label + ' ' + fmt(v.p)).join(' · ');
      detail = card('Détail ' + S.tf, rowsHtml([['EMA20 / 50 / 200', [x.e20, x.e50, x.e200].map(e => fmt(e[i])).join(' / ')], ['RSI 14', x.rsi[i]?.toFixed(1)], ['MACD (histogramme)', fmt(x.macd.hist[i], pip + 1)], ['ATR 14', fmt(x.atr[i])], ['Bollinger', bb ? fmt(bb.l) + ' – ' + fmt(bb.u) : '—'], ['Dernier chandelier', p ? p.name : 'Aucun motif net']]) + `<p class="sm">${a.trend.factors.join('<br>')}</p><p class="sm mu">Derniers pivots : ${pv}</p>`); }
    return card('Multi-unités de temps', `<table><tr><th>UT</th><th>Tendance</th><th>RSI</th><th>ADX</th><th>Structure</th></tr>${rows}</table><p class="sm mu">⚠ = contredit l’unité supérieure ${HIGHER[S.tf] || ''}.</p>`) + detail;
  },
  forecast() {
    const a = ana[S.tf]; if (!a) return card('Prévisions', 'Données indisponibles.');
    const x = a.x, st = x.st.state.at(-1), atr = x.atr.at(-1), lv = E.levels(x.pv, price, 0.5 * atr, 12);
    const tg = d => { const l = lv.filter(v => (v.p - (d > 0 ? st.H : st.L)) * d > 0).map(v => v.p).sort((p, q) => (p - q) * d).slice(0, 2); return l.length ? l.map(v => fmt(v)).join(', ') : fmt((d > 0 ? st.H : st.L) + d * 2 * atr) + ' (projection 2 ATR)'; };
    const sc = d => { const T = d > 0 ? st.H : st.L, I = d > 0 ? st.L : st.H; return T === null || I === null ? 'Pas assez de pivots.' : rowsHtml([['Condition', 'Clôture ' + S.tf + (d > 0 ? ' au-dessus de ' : ' sous ') + fmt(T)], ['Objectifs', tg(d)], ['Invalidation', 'Clôture ' + (d > 0 ? 'sous ' : 'au-dessus de ') + fmt(I)]]); };
    const f = E.frequency(x, a.trend.dir), pc = v => f.n ? Math.round(100 * v / f.n) + ' %' : '—';
    return card('Scénario haussier', sc(1), 'good') + card('Scénario baissier', sc(-1), 'bad') + card('Scénario neutre : ne rien faire', `<p>Tant que le prix reste entre ${fmt(st.L)} et ${fmt(st.H)} sans clôture hors de cette zone, ou si l’ADX est sous 18 (actuel : ${x.adx.at(-1)?.toFixed(0)}), ou autour d’une annonce majeure.</p>`, 'warn')
      + card('Fréquences observées dans le passé', f.n < 30 ? `<p>Échantillon insuffisant (${f.n} cas).</p>` : rowsHtml([['+1 ATR touché en premier', pc(f.up)], ['−1 ATR touché en premier', pc(f.down)], ['Ni l’un ni l’autre / ambigu', pc(f.none)]]) + `<p class="sm mu">Méthode : ${f.n} moments passés non chevauchants où la tendance ${S.tf} était la même qu’aujourd’hui ; horizon 20 bougies (${dur(20 * TFS[S.tf])}). Ce sont des fréquences sur l’historique chargé, pas une certitude ni une garantie pour la suite.</p>`);
  },
  signals() { const list = store.get('positions', []); return signalCard() + card('Historique des positions', list.length ? `<table><tr><th>Actif / heure</th><th>Sens</th><th>Entrée</th><th>Statut</th></tr>${list.slice(0, 50).map(s => `<tr><td>${name(s.sym)} ${s.tf}<br><span class="mu sm">${when(s.t)}</span></td><td class="${cls(s.dir)}">${s.dir > 0 ? 'BUY' : 'SELL'}</td><td>${fmt(s.entry, s.pip)}</td><td>${s.done ? s.result : 'En cours'}</td></tr>`).join('')}</table><p class="sm mu">Statuts mis à jour quand l’actif est affiché dans l’application.</p>` : '<p class="mu">Aucune position enregistrée.</p>'); },
  risk() { const h = idea();
    return card('Calculateur de position · ' + name(S.symbol), `<div class="chips">${[5, 10, 15, 20, 50, 100].map(v => `<button data-bal="${v}" class="${+S.balance === v ? 'on' : ''}">${v} $</button>`).join('')}</div>
    <div class="grid">${[['balance', 'Solde ($)', S.balance], ['riskPct', 'Risque par trade (%)', S.riskPct], ['leverage', 'Levier (1:x)', S.leverage]].map(f => `<div><label>${f[1]}</label><input inputmode="decimal" data-set="${f[0]}" value="${esc(f[2])}"></div>`).join('')}
    <div><label>Entrée</label><input inputmode="decimal" id="rE" value="${fmt(h ? h.entry : price).replace('—', '')}"></div><div><label>Stop Loss</label><input inputmode="decimal" id="rS" value="${h ? fmt(h.sl) : ''}"></div><div><label>Take Profit</label><input inputmode="decimal" id="rT" value="${h ? fmt(h.tp) : ''}"></div></div><div id="rOut"></div>`); },
  calendar() { return card('Bloquer les signaux autour d’une annonce', `<p class="sm">Recopiez l’heure de la prochaine annonce importante (l’application ne peut pas lire le calendrier intégré). Aucun signal 30 min avant et après.</p><input type="datetime-local" data-set="newsAt" value="${esc(S.newsAt)}">`) + '<div class="tv" id="tv"></div>' + card('Effet habituel sur l’or (tendance, pas une règle)', rowsHtml([['CPI, PPI, PCE plus forts que prévu', 'Dollar et taux montent : pression baissière'], ['NFP fort, chômage en baisse', 'Pression baissière'], ['PIB plus faible que prévu', 'Plutôt favorable à l’or'], ['Fed restrictive (FOMC, discours)', 'Pression baissière'], ['Baisse des taux attendue', 'Plutôt haussier'], ['Rendements US et DXY en hausse', 'Pression baissière'], ['Tensions géopolitiques', 'Souvent haussier (valeur refuge)']])) + '<p class="sm"><a class="ac" href="https://www.federalreserve.gov/newsevents.htm" target="_blank" rel="noopener">Communiqués officiels de la Fed</a></p>'; },
  news() { return '<p class="sm mu">Fil fourni par TradingView (source et heure sur chaque titre).</p><div class="tv" id="tv"></div>'; },
  sessions() { const s = sessions(), ov = s[2].active && s[3].active; return card('Sessions (heure de votre téléphone)', `<table><tr><th>Place</th><th>Heure sur place</th><th>Ouvre</th><th>Ferme</th></tr>${s.map(v => `<tr><td>${v.active ? '<span class="up">●</span>' : '<span class="mu">○</span>'} ${v.n}</td><td>${v.local}</td><td>${hm(v.open)}</td><td>${hm(v.close)}</td></tr>`).join('')}</table><p class="sm">Londres + New York : ${hm(s[3].open)} – ${hm(s[2].close)} ${ov ? '<b class="ac">(en cours, volatilité souvent élevée)</b>' : ''}</p><p class="sm mu">Changements d’heure pris en compte. Jours fériés non pris en compte.</p>`); },
  backtest() {
    const n = ana[S.tf]?.x.d.length || 0, rows = Object.entries(E.STRATEGIES).map(([k, v]) => { const r = runBacktest(k); return r ? [v, r] : null; }).filter(Boolean);
    const m = (l, f) => `<tr><td>${l}</td>${rows.map(r => `<td>${f(r[1].m)}</td>`).join('')}</tr>`;
    const group = (label, key) => { const g = {}; (rows.find(r => r[0] === E.STRATEGIES[S.strat])?.[1].trades || []).forEach(t => (g[key(t)] = g[key(t)] || []).push(t)); return card(label, `<table><tr><th></th><th>Trades</th><th>Gagnants</th><th>Espérance</th></tr>${Object.entries(g).map(([k, v]) => { const x = E.metrics(v); return `<tr><td>${k}</td><td>${x.n}</td><td>${Math.round(x.winRate * 100)} %</td><td class="${cls(x.exp)}">${x.exp.toFixed(2)} R</td></tr>`; }).join('')}</table>`); };
    return card(`Backtest ${name(S.symbol)} ${S.tf}`, `<p class="sm mu">${n} bougies réelles${n ? ' du ' + when(ana[S.tf].x.d[0].t) + ' au ' + when(ana[S.tf].x.d.at(-1).t) : ''}. Coûts : spread ${spreadOf(S.symbol)} + glissement. Sortie à ${S.rr}R, au SL ou après 96 bougies. Filtre strict appliqué.</p><button class="btn" id="more">Charger plus d’historique</button>
    <table><tr><th></th>${rows.map(r => `<th>${r[0]}</th>`).join('')}</tr>${m('Trades', x => x.n)}${m('Réussite', x => Math.round(x.winRate * 100) + ' %')}${m('Profit factor', x => isFinite(x.pf) ? x.pf.toFixed(2) : '∞')}${m('Drawdown max', x => x.dd.toFixed(1) + ' R')}${m('Gain moyen', x => x.avgWin.toFixed(2) + ' R')}${m('Perte moyenne', x => x.avgLoss.toFixed(2) + ' R')}${m('Espérance', x => `<span class="${cls(x.exp)}">${x.exp.toFixed(2)} R</span>`)}${m('Total', x => x.total.toFixed(1) + ' R')}</table>
    ${rows.map(r => `<p class="sm ${r[1].v.ok ? 'up' : 'dn'}">${r[0]} : ${r[1].v.ok ? 'validée' : 'non validée, ' + r[1].v.reason}</p>`).join('')}<p class="sm">Une stratégie validée sur le passé peut perdre ensuite. En essayer beaucoup augmente les bons résultats dus au hasard. Moins de 100 trades ne prouve rien.</p>`) + card('Effet du filtre strict', `<table><tr><th></th><th>Sans filtre</th><th>Avec filtre</th></tr>${Object.entries(E.STRATEGIES).map(([k, v]) => { const a = runBacktest(k, false), b = runBacktest(k); return a ? `<tr><td>${v}</td><td>${a.m.n} tr. · ${a.m.exp.toFixed(2)} R</td><td>${b.m.n} tr. · ${b.m.exp.toFixed(2)} R</td></tr>` : ''; }).join('')}</table><p class="sm mu">Nombre de trades et gain moyen par trade.</p>`) + group('Par score de qualité', t => t.q >= 5 ? '5 à 7' : '0 à 4') + group('Par session', t => t.session) + group('Par sens', t => t.dir > 0 ? 'Achats' : 'Ventes') + group('Par mois', t => new Date(t.t * 1000).toISOString().slice(0, 7));
  },
  journal() {
    const j = store.get('journal', []), since = d => j.filter(t => Date.now() - new Date(t.date) < d * 864e5 && t.pnl !== ''), sum = a => a.reduce((s, t) => s + (+t.pnl || 0), 0);
    const err = {}; j.forEach(t => (t.errors || []).forEach(e => { err[e] = err[e] || { n: 0, p: 0 }; err[e].n++; err[e].p += +t.pnl || 0; }));
    const yes = j.filter(t => t.plan === 'oui'), no = j.filter(t => t.plan === 'non');
    const pre = idea();
    return card('Bilan', rowsHtml([['Aujourd’hui', money(day().pnl)], ['7 jours', money(sum(since(7))) + ' · ' + since(7).length + ' trades'], ['30 jours', money(sum(since(30))) + ' · ' + since(30).length + ' trades'], ['Plan respecté', yes.length + ' trades · ' + money(sum(yes))], ['Plan non respecté', no.length + ' trades · ' + money(sum(no))]]) + Object.entries(err).sort((a, b) => a[1].p - b[1].p).map(([k, v]) => `<p class="sm dn">Erreur « ${esc(k)} » : ${v.n} fois, résultat ${money(v.p)}</p>`).join(''))
    + card('Nouveau trade', `<form id="jf"><div class="grid">${[['asset', 'Actif', name(S.symbol)], ['dir', 'Sens (BUY/SELL)', pre ? (pre.dir > 0 ? 'BUY' : 'SELL') : ''], ['entry', 'Entrée', pre ? fmt(pre.entry) : ''], ['sl', 'SL', pre ? fmt(pre.sl) : ''], ['tp', 'TP', pre ? fmt(pre.tp) : ''], ['lot', 'Lot', '0.01'], ['pnl', 'Gain/perte ($, vide si ouvert)', ''], ['risk', 'Risque au SL ($)', '']].map(f => `<div><label>${f[1]}</label><input name="${f[0]}" value="${f[2]}"></div>`).join('')}</div>
    <label>Motif d’entrée</label><textarea name="why" rows="2"></textarea><label>Plan respecté ?</label><select name="plan"><option value="oui">Oui</option><option value="non">Non</option></select>
    <label>Erreurs</label>${['Sans stop loss', 'Stop déplacé', 'Lot trop gros', 'Entrée par peur de rater', 'Revanche après une perte', 'Contre la tendance', 'Pendant une annonce', 'Sortie trop tôt'].map(e => `<label><input type="checkbox" name="errors" value="${e}" style="width:auto;min-height:0"> ${e}</label>`).join('')}
    <label>Leçon à retenir</label><textarea name="lesson" rows="2"></textarea><label>Capture du graphique</label><input type="file" name="shot" accept="image/*"><p></p><button class="btn go">Enregistrer</button></form>`)
    + j.map(t => card(`${new Date(t.date).toLocaleString('fr-FR')} · ${esc(t.asset)} ${esc(t.dir)}`, `<p>Entrée ${esc(t.entry)} · SL ${esc(t.sl)} · TP ${esc(t.tp)} · lot ${esc(t.lot)} · <b class="${cls(+t.pnl)}">${t.pnl === '' ? 'ouvert' : esc(t.pnl) + ' $'}</b></p><p class="sm">${esc(t.why)} ${esc(t.lesson)}</p>${t.shot ? `<img class="shot" src="${esc(t.shot)}" alt="Capture">` : ''}<p>${t.pnl === '' ? `<button class="btn" data-close="${t.id}">Saisir le résultat</button> ` : ''}<button class="btn" data-del="${t.id}">Supprimer</button></p>`)).join('');
  },
  settings() {
    const inp = (k, l, v) => `<label>${l}</label><input inputmode="decimal" data-set="${k}" value="${esc(v)}">`;
    const all = catalog.length ? catalog.map(c => [c.s, c.n]) : Object.entries(SYMS);
    return card('Stratégie et risque', `<label>Stratégie</label><select data-set="strat">${Object.entries(E.STRATEGIES).map(([k, v]) => `<option value="${k}" ${k === S.strat ? 'selected' : ''}>${v}</option>`).join('')}</select>${inp('rr', 'Sortie du backtest (multiple de R)', S.rr)}${inp('dailyPct', 'Perte maximale par jour (%)', S.dailyPct)}${inp('maxTrades', 'Trades maximum par jour', S.maxTrades)}`)
    + card(name(S.symbol) + ' : à vérifier dans MT5', `${inp('contract', 'Taille du contrat (1 lot)', contractOf(S.symbol))}${inp('minLot', 'Lot minimum', minLotOf(S.symbol))}${inp('spread', 'Spread (en prix)', spreadOf(S.symbol))}<p class="sm mu">MT5 › Cotations › appui long sur le symbole › Spécification. Sur un compte cent, saisissez aussi le solde converti en dollars.</p>`)
    + card('Actifs suivis', `${S.watch.map(s => `<div class="row"><span>${esc(name(s))}</span><span><button class="btn" data-rm="${esc(s)}">Retirer</button></span></div>`).join('')}<label>Ajouter</label><select id="add"><option value="">Choisir…</option>${all.filter(a => !S.watch.includes(a[0])).map(a => `<option value="${esc(a[0])}">${esc(a[1])}</option>`).join('')}</select>`)
    + card('Alertes', '<button class="btn" id="notif">Autoriser les notifications</button><p class="sm mu">Elles ne fonctionnent que lorsque l’application est ouverte. Sur iPhone, installez-la d’abord sur l’écran d’accueil.</p>')
    + card('Sauvegarde et synchronisation', '<button class="btn" id="exp">Exporter</button><label>Importer une sauvegarde</label><input type="file" id="imp" accept="application/json">');
  }
};
const ICONS = { chart: '<path d="M7 4v3m0 8v5M17 2v5m0 7v4"/><rect x="4.5" y="7" width="5" height="8" rx="1"/><rect x="14.5" y="7" width="5" height="7" rx="1"/>', scan: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', results: '<path d="M4 20V11m8 9V4m8 16v-6"/>', risk: '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>' };
const NAV = [['chart', 'Graphique'], ['scan', 'Scanner'], ['results', 'Résultats'], ['risk', 'Risque'], ['menu', 'Plus']];
VIEWS.menu = () => [['signals', 'Positions validées'], ['home', 'Tableau de bord'], ['analysis', 'Analyse du marché'], ['forecast', 'Prévisions'], ['calendar', 'Calendrier économique'], ['news', 'Actualités'], ['sessions', 'Sessions'], ['backtest', 'Backtesting'], ['journal', 'Journal'], ['settings', 'Paramètres'], ['diag', 'Vérification des données']].map(v => `<button class="item" data-go="${v[0]}">${v[1]}<span>›</span></button>`).join('');

function render() {
  $('#nav').innerHTML = NAV.map(n => `<button data-go="${n[0]}" class="${n[0] === view ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[n[0]]}</svg>${n[1]}</button>`).join('');
  try { $('#view').innerHTML = (loading && !['chart', 'scan', 'results', 'journal', 'settings', 'sessions', 'calendar', 'news', 'menu', 'diag'].includes(view)) ? card('Chargement', 'Récupération des données de marché…') : VIEWS[view](); }
  catch (e) { $('#view').innerHTML = card('Erreur', esc(e.message), 'bad'); return; }
  if (view === 'chart') { setupChart(); under(); for (const id of ['#assets', '#tfs']) { const box = $(id), on = box && box.querySelector('.on'); if (on) box.scrollLeft = on.offsetLeft - box.clientWidth / 2; } } if (view === 'risk') calcRisk();
  if (view === 'calendar') widget('events', { colorTheme: 'dark', isTransparent: false, width: '100%', height: '100%', locale: 'fr', importanceFilter: '0,1', countryFilter: 'us,eu,gb,jp,au' });
  if (view === 'news') widget('timeline', { colorTheme: 'dark', isTransparent: false, width: '100%', height: '100%', locale: 'fr', displayMode: 'regular', feedMode: 'all_symbols' });
}
function widget(kind, cfg) { const box = $('#tv'); if (!box) return; box.innerHTML = '<div class="tradingview-widget-container" style="height:100%"><div class="tradingview-widget-container__widget"></div></div>'; const s = document.createElement('script'); s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-' + kind + '.js'; s.async = true; s.textContent = JSON.stringify(cfg); s.onerror = () => box.textContent = 'Widget TradingView indisponible.'; box.firstChild.appendChild(s); }
function calcRisk() {
  const out = $('#rOut'); if (!out) return; const n = id => parseFloat(String($(id).value).replace(',', '.'));
  const p = E.position({ balance: +S.balance, riskPct: +S.riskPct, entry: n('#rE'), sl: n('#rS'), tp: n('#rT') || null, contract: contractOf(S.symbol), conv: convOf(), minLot: minLotOf(S.symbol), leverage: +S.leverage });
  if (!p) { out.innerHTML = '<p class="mu">Saisissez l’entrée et le stop.</p>'; return; }
  const open = store.get('journal', []).filter(t => t.pnl === '').reduce((s, t) => s + (+t.risk || 0), 0);
  out.innerHTML = (p.ok ? `<p class="big up">Lot : ${p.lot}</p>` : `<p class="big dn">Capital insuffisant</p><p>Le lot minimum dépasse votre risque de ${esc(S.riskPct)} %. Solde nécessaire : ${money(p.minBalance)}.</p>`) + rowsHtml([['Perte au SL' + (p.ok ? '' : ' (lot minimum)'), money(p.loss) + ' (' + p.lossPct.toFixed(1) + ' %)'], ['Gain au TP', money(p.gain)], ['Ratio risque/rendement', p.rr ? '1:' + p.rr.toFixed(2) : '—'], ['Marge nécessaire', money(p.margin)], ['Valeur d’un mouvement de 1.0', money(p.unit)], ['Risque des positions ouvertes + ce trade', money(open + (p.ok ? p.loss : 0))]]) + (p.margin > S.balance ? '<p class="dn">Marge supérieure au solde.</p>' : '');
}

/* ---------- Graphique ---------- */
const LAYERS = { sig: 'Signaux', lv: 'S/R · EQH/EQL', struct: 'Structure', ema: 'EMA', struct: 'Structure', zones: 'FVG / OB', liq: 'Balayages', fib: 'Fibonacci', bb: 'Bollinger', chan: 'Canal' };
const layers = store.get('layers2', { sig: true, lv: true, struct: true, ema: true });
let chartTf = S.tf, zoom = 70, offset = 0;
const arrow = d => d > 0 ? '▲' : d < 0 ? '▼' : '►';
function trendCard() {
  const a = ana[chartTf]; if (!a) return card('Tendance du marché', 'Calcul en cours…');
  const all = Object.keys(TFS).filter(t => ana[t]).map(t => `<span class="${cls(ana[t].trend.dir)}">${t}&nbsp;${arrow(ana[t].trend.dir)}</span>`).join(' · ');
  return card('Tendance du marché · ' + name(S.symbol) + ' ' + chartTf, `<div class="big ${cls(a.trend.dir)}">${arrow(a.trend.dir)} ${a.trend.label}</div><p>${all}</p><p class="sm mu">▲ hausse · ▼ baisse · ► sans direction. Calculée sur les dernières bougies reçues.</p>`);
}
function under() {
  const box = $('#under'); if (!box) return;
  if (!HIGHER[chartTf]) { box.innerHTML = box.shown = trendCard() + card('W1', 'Lecture de la tendance seulement : pas de signal sur cette unité.'); return; }
  const g = current();
  const html = loading ? card(name(S.symbol), 'Actualisation des données…') : g.status === 'none' ? card('Position validée ' + S.tf, `<b class="ac">NO TRADE</b> · ${esc(g.reason)}`, 'warn')
    : card('Position validée ' + S.tf, `<div class="big ${cls(g.pos.dir)}">${g.pos.dir > 0 ? 'BUY ▲' : 'SELL ▼'}</div>${posTiles(g.pos)}${rowsHtml([['Repère 1R', fmt(g.pos.tp1)]])}<p class="sm mu">${pct(g.pos.stats.win)} de gains sur ${g.pos.stats.n} trades passés. Aucune garantie.</p><p><button class="btn" data-go="signals">Détails et risque</button></p>`, g.pos.dir > 0 ? 'good' : 'bad');
  const full = trendCard() + html + (loading ? '' : quickCard()); if (box.shown !== full) box.innerHTML = box.shown = full;
}
/* signaux passés : calculés sans regard vers le futur, une fois par analyse */
function marks(a) {
  const h = HIGHER[chartTf]; if (!h || !ana[h]) return [];
  const key = [S.strat, S.rr].join(); if (a.marksKey !== key) { a.marksKey = key; a.marks = E.backtest(a.x, { x: ana[h].x, sec: TFS[h] }, TFS[chartTf], costs()); }
  return a.marks;
}
function setupChart() {
  const cv = $('#cv'), pts = new Map(); let sx = 0, so = 0, dist = 0;
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, e); sx = e.clientX; so = offset; dist = 0; };
  cv.onpointermove = e => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, e);
    if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); if (dist) zoom = Math.min(300, Math.max(20, zoom * dist / d)); dist = d; }
    else offset = Math.max(0, so + Math.round((e.clientX - sx) / (cv.clientWidth / zoom))); draw(); };
  cv.onpointerup = cv.onpointercancel = e => { pts.delete(e.pointerId); if (pts.size === 1) { const p = [...pts.values()][0]; sx = p.clientX; so = offset; } };
  cv.onwheel = e => { e.preventDefault(); zoom = Math.min(300, Math.max(20, zoom * (e.deltaY > 0 ? 1.1 : .9))); paint(); };
  draw();
}
function draw() {
  const cv = $('#cv'); if (!cv) return; const all = raw[chartTf], r = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; cv.width = W * r; cv.height = H * r;
  const g = cv.getContext('2d'); g.scale(r, r); g.font = '10px system-ui';
  if (!all || all.length < 30) { g.fillStyle = '#8b98a9'; g.fillText(loading ? 'Chargement ' + name(S.symbol) + '…' : 'Aucune donnée ' + name(S.symbol) + ' ' + chartTf + ' (voir Plus › Vérification)', 20, 30); return; }
  const a = ana[chartTf], live = layers.sig && !offset && !loading && chartTf === S.tf ? idea() : null; offset = Math.min(offset, all.length - 20);
  const n = Math.round(zoom), end = all.length - offset, start = Math.max(0, end - n), v = all.slice(start, end), pw = W - 58, ph = H - 18, bw = pw / (n + (live ? n * 0.18 : 4));
  let lo = Math.min(...v.map(k => k.l)), hi = Math.max(...v.map(k => k.h)); if (live) { lo = Math.min(lo, live.sl, live.tp); hi = Math.max(hi, live.sl, live.tp); }
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const X = i => (i - start + 0.5) * bw, Y = p => (hi - p) / (hi - lo) * ph;
  const line = (x1, y1, x2, y2, c, dash = []) => { g.strokeStyle = c; g.setLineDash(dash); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); g.setLineDash([]); };
  const text = (t, x, y, c) => { g.fillStyle = c; g.fillText(t, x, y); };
  const hline = (p, c, label, from = 0, dash = [4, 3]) => { if (p < lo || p > hi) return; line(Math.max(0, from), Y(p), pw, Y(p), c, dash); text(label, pw - g.measureText(label).width - 3, Y(p) - 2, c); };
  for (let i = 0; i <= 5; i++) { const p = lo + (hi - lo) * i / 5; line(0, Y(p), pw, Y(p), '#1b2430'); text(fmt(p), pw + 4, Math.max(9, Y(p) + 3), '#8b98a9'); }
  g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
  if (a && layers.zones) {
    const zone = (z, c, label) => { const from = Math.max(z.born, start); if (z.born >= end) return; g.fillStyle = c; g.fillRect(X(z.i), Y(z.hi), pw - X(z.i), Math.max(1, Y(z.lo) - Y(z.hi))); text(label, Math.max(2, X(from)), Y(z.hi) + 10, '#8b98a9'); };
    (a.fvg || (a.fvg = E.fvgs(a.x.d))).filter(z => z.end === null).slice(-5).forEach(z => zone(z, z.dir > 0 ? 'rgba(46,189,133,.14)' : 'rgba(246,70,93,.14)', 'FVG'));
    a.x.st.blocks.filter(z => z.end === null).slice(-3).forEach(z => zone(z, 'rgba(212,169,73,.16)', z.dir > 0 ? 'OB demande' : 'OB offre'));
  }
  v.forEach((k, j) => { const i = start + j, c = k.c >= k.o ? '#2ebd85' : '#f6465d'; line(X(i), Y(k.h), X(i), Y(k.l), c); g.fillStyle = c; g.fillRect(X(i) - bw * .35, Y(Math.max(k.o, k.c)), bw * .7, Math.max(1, Math.abs(Y(k.o) - Y(k.c)))); });
  const curve = (arr, c) => { g.strokeStyle = c; g.beginPath(); let on = false; for (let i = start; i < Math.min(end, arr.length); i++) { if (arr[i] === null) continue; on ? g.lineTo(X(i), Y(arr[i])) : g.moveTo(X(i), Y(arr[i])); on = true; } g.stroke(); };
  if (a) {
    const x = a.x, atr = x.atr.at(-1);
    if (layers.ema) { curve(x.e20, '#4c9aff'); curve(x.e50, '#d4a949'); curve(x.e200, '#b57bff'); }
    if (layers.bb) { const b = E.bollinger(x.c); curve(b.map(z => z && z.u), '#566'); curve(b.map(z => z && z.l), '#566'); }
    if (layers.struct && bw > 2.5) { x.pv.filter(p => p.i >= start && p.i < end).forEach(p => text(p.label, X(p.i) - 7, Y(p.p) + (p.type === 'H' ? -4 : 12), '#c9d4e0'));
      x.st.events.filter(e => e.i >= start && e.from < end).slice(-6).forEach(e => { const c = e.dir > 0 ? '#2ebd85' : '#f6465d'; line(X(e.from), Y(e.p), X(e.i), Y(e.p), c); text(e.type, (X(e.from) + X(e.i)) / 2 - 10, Y(e.p) - 3, c); }); }
    if (layers.liq) x.st.sweeps.filter(e => e.i >= start && e.i < end).slice(-8).forEach(e => text('✕' + e.side, X(e.i) - 10, Y(e.dir < 0 ? x.d[e.i].h : x.d[e.i].l) + (e.dir < 0 ? -12 : 20), '#ff9f43'));
    if (layers.lv) { E.levels(x.pv, x.c.at(-1), 0.5 * atr).forEach(l => hline(l.p, l.type === 'R' ? '#f6465d' : '#2ebd85', l.type + ' ×' + l.n)); E.equals(x.pv, 0.1 * atr).slice(-4).forEach(q => hline(q.p, '#4c9aff', q.type, X(q.a), [2, 2])); }
    if (layers.fib) { const h = [...x.pv].reverse().find(p => p.type === 'H'), l = [...x.pv].reverse().find(p => p.type === 'L'); if (h && l) { const [from, to] = h.i > l.i ? [l, h] : [h, l]; [0, .382, .5, .618, .786, 1].forEach(f => hline(to.p - (to.p - from.p) * f, '#8b7a4a', 'Fib ' + f, X(from.i), [1, 3])); } }
    if (layers.chan) { const N = Math.min(100, x.c.length), y = x.c.slice(-N), mx = (N - 1) / 2, my = y.reduce((s, q) => s + q, 0) / N, sl = y.reduce((s, q, i) => s + (i - mx) * (q - my), 0) / y.reduce((s, q, i) => s + (i - mx) ** 2, 0), sd = Math.sqrt(y.reduce((s, q, i) => s + (q - my - sl * (i - mx)) ** 2, 0) / N), i0 = x.c.length - N;
      for (const k of [-2, 0, 2]) line(X(i0), Y(my - sl * mx + k * sd), X(x.c.length - 1), Y(my + sl * mx + k * sd), '#7a8aa0', k ? [] : [3, 3]); }
    if (layers.sig) for (const t of marks(a)) { const i = a.x.d.findIndex(k => k.t === t.t); if (i < start || i >= end) continue;
      const up = t.dir > 0, cx = X(i), y = up ? Y(a.x.d[i].l) + 16 : Y(a.x.d[i].h) - 16, c = up ? '#2ebd85' : '#f6465d';
      g.beginPath(); g.moveTo(cx, y + (up ? -7 : 7)); g.lineTo(cx - 5, y + (up ? 2 : -2)); g.lineTo(cx + 5, y + (up ? 2 : -2)); g.closePath(); g.strokeStyle = g.fillStyle = c; t.r > 0 ? g.fill() : g.stroke();
      text(up ? 'BUY' : 'SELL', cx - 10, y + (up ? 12 : -5), c); }
  }
  if (live) { const x0 = X(Math.max(start, all.findIndex(k => k.t === live.t))), box = (p, q, c) => { g.fillStyle = c; g.fillRect(x0, Math.min(Y(p), Y(q)), pw - x0, Math.abs(Y(p) - Y(q))); };
    const band = 0.15 * live.atr; box(live.entry, live.sl, 'rgba(246,70,93,.20)'); box(live.entry, live.tp, 'rgba(46,189,133,.14)'); box(live.entry - band, live.entry + band, 'rgba(212,169,73,.40)');
    hline(live.entry, '#d4a949', (live.status ? 'Rapide ' : '') + (live.dir > 0 ? 'BUY ' : 'SELL ') + fmt(live.entry), x0, []); hline(live.sl, '#f6465d', 'SL ' + fmt(live.sl), x0, []); hline(live.tp1, '#2ebd85', '1R ' + fmt(live.tp1), x0); hline(live.tp, '#2ebd85', 'TP ' + fmt(live.tp), x0, []); }
  g.restore();
  if (price !== null && !offset) { g.fillStyle = '#d4a949'; g.fillRect(pw, Y(price) - 7, 58, 14); text(fmt(price), pw + 4, Y(price) + 3, '#111'); }
  for (let j = 0; j < v.length; j += Math.ceil(n / 4)) text(when(v[j].t), X(start + j), H - 5, '#8b98a9');
}

/* ---------- Vérification ---------- */
async function runCheck(btn) {
  btn.disabled = true; const out = $('#diagOut'); out.innerHTML = '';
  for (const s of S.watch) { let res;
    try { if (catalog.length && !info(s)) res = '<span class="dn">✗ absent du flux Deriv</span>';
      else { const d = await candles(s, 60, 2); const l = d[d.length - 1];
        res = !l ? '<span class="dn">✗ aucune bougie</span>' : now() - l.t < 180 ? `<span class="up">✓ en direct</span> ${l.c}` : `<span class="ac">${isClosed(s) ? 'marché fermé' : 'prix ancien'}</span> ${l.c}<br><span class="sm mu">${when(l.t)}</span>`; } }
    catch (e) { res = `<span class="dn">✗ ${esc(e.message)}</span>`; }
    out.insertAdjacentHTML('beforeend', `<div class="row"><span>${esc(name(s))}</span><span>${res}</span></div>`); }
  btn.disabled = false;
}
/* ---------- Événements ---------- */
function fillSelects() {
  $('#sym').innerHTML = S.watch.map(s => `<option value="${esc(s)}" ${s === S.symbol ? 'selected' : ''}>${esc(name(s))}</option>`).join('');
  $('#tf').innerHTML = Object.keys(HIGHER).map(t => `<option ${t === S.tf ? 'selected' : ''}>${t}</option>`).join('');
}
function shrink(file) { return new Promise(ok => { const img = new Image(), u = URL.createObjectURL(file); img.onload = () => { const k = Math.min(1, 700 / img.width), c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u); ok(c.toDataURL('image/jpeg', .6)); }; img.onerror = () => ok(''); img.src = u; }); }
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  if (d.go) { view = d.go; if (view === 'chart' && chartTf !== 'W1') chartTf = S.tf; render(); scrollTo(0, 0);
    if (view === 'scan' && !scan.busy && Date.now() - scan.at > 120000) runScan(); if (view === 'results') refreshTrack(); }
  else if (d.scan) { if (!scan.busy) runScan(); }
  else if (d.scantf) { scan.tf = d.scantf; runScan(); }
  else if (d.refresh) refreshTrack();
  else if (d.min !== undefined) { S.minScore = +d.min; save(); if (view === 'scan') runScan(); else { under(); paint(); if (view !== 'chart') render(); } }
  else if (d.open) { const same = d.open === S.symbol; view = 'chart'; S.tf = chartTf = scan.tf || S.tf; S.symbol = d.open; offset = 0; bt = null; save(); fillSelects();
    if (same) { if (!loading) updateSignals(); render(); deepen(S.tf); deepen(HIGHER[S.tf]); } else loadSymbol(); scrollTo(0, 0); }
  else if (d.asset) selectAsset(d.asset);
  else if (d.tf) setTf(d.tf);
  else if (b.id === 'check') runCheck(b);
  else if (d.layer) { layers[d.layer] = !layers[d.layer]; store.set('layers2', layers); render(); }
  else if (d.z !== undefined) { if (+d.z) zoom = Math.min(300, Math.max(20, zoom * d.z)); else offset = 0; draw(); }
  else if (d.bal) { S.balance = +d.bal; save(); render(); }
  else if (d.rm) { if (S.watch.length > 1) { S.watch = S.watch.filter(s => s !== d.rm); if (S.symbol === d.rm) { S.symbol = S.watch[0]; loadSymbol(); } save(); fillSelects(); render(); } }
  else if (d.del) { if (confirm('Supprimer ce trade ?')) { store.set('journal', store.get('journal', []).filter(t => t.id != d.del)); render(); } }
  else if (d.close) { const v = prompt('Gain ou perte en $ (ex. -1.20)'); const n = parseFloat((v || '').replace(',', '.')); if (isFinite(n)) { store.set('journal', store.get('journal', []).map(t => t.id == d.close ? { ...t, pnl: String(n) } : t)); render(); } }
  else if (b.id === 'more') { const tf = S.tf, sym = S.symbol; b.textContent = 'Chargement…'; try { for (let k = 0; k < 3; k++) { const d0 = raw[tf]; const older = await candles(sym, TFS[tf], 5000, d0[0].t - 1); if (sym !== S.symbol || tf !== S.tf) return; const add = older.filter(c => c.t < raw[tf][0].t); if (!add.length) { toast('Plus d’historique disponible.'); break; } raw[tf] = add.concat(raw[tf]); }
      const h = HIGHER[tf]; if (h !== 'W1') { const older = await candles(sym, TFS[h], 5000); if (older.length > raw[h].length) raw[h] = older; } } catch (err) { toast(err.message); } analyse(); render(); }
  else if (b.id === 'notif') { if (!('Notification' in window)) return toast('Notifications indisponibles : installez l’application sur l’écran d’accueil.'); toast('Notifications : ' + await Notification.requestPermission()); }
  else if (b.id === 'exp') { const data = JSON.stringify({ settings: S, journal: store.get('journal', []), positions: store.get('positions', []), track: store.get('track', []) }), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = 'trading-sauvegarde.json'; a.click(); }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'sym') selectAsset(t.value);
  else if (t.id === 'tf') setTf(t.value);
  else if (t.id === 'add' && t.value) { S.watch.push(t.value); save(); fillSelects(); render(); }
  else if (t.id === 'imp' && t.files[0]) { try { const d = JSON.parse(await t.files[0].text()); if (!d.settings || !Array.isArray(d.journal)) throw 0; store.set('settings', d.settings); store.set('journal', d.journal); store.set('positions', d.positions || []); store.set('track', d.track || []); location.reload(); } catch { toast('Fichier de sauvegarde invalide.'); } }
  else if (t.dataset.set) { const k = t.dataset.set;
    if (k === 'strat' || k === 'newsAt') S[k] = t.value; else { const n = parseFloat(t.value.replace(',', '.')); if (!(n > 0)) return toast('Valeur invalide.'); if (['contract', 'minLot', 'spread'].includes(k)) S[k][S.symbol] = n; else S[k] = n; }
    save(); if (view === 'risk') calcRisk(); }
});
document.addEventListener('input', e => { if (['rE', 'rS', 'rT'].includes(e.target.id)) calcRisk(); });
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = new FormData(e.target), t = Object.fromEntries(f); t.errors = f.getAll('errors'); t.pnl = t.pnl.trim().replace(',', '.'); t.shot = t.shot && t.shot.size ? await shrink(t.shot) : ''; t.id = Date.now(); t.date = new Date().toISOString();
  if (store.set('journal', [t, ...store.get('journal', [])])) { toast('Trade enregistré.'); render(); }
});
setInterval(() => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ ping: 1 })); }, 30000);
setInterval(() => { setStatus(loading ? 'Chargement…' : ''); if (view === 'sessions') render();
  if (S.newsAt) { const m = (new Date(S.newsAt) - Date.now()) / 60000; if (m > 0 && m <= 30) alertOnce('news' + S.newsAt, 'Annonce importante dans moins de 30 minutes'); }
  const p = zoneParts('America/New_York'); if (p.weekday === 'Fri' && +p.hour === 16 && +p.minute >= 30 && S.symbol !== 'cryBTCUSD') alertOnce('close' + p.day + p.month, 'Le marché ferme dans moins de 30 minutes'); }, 30000);
/* au retour dans l'application, recharger pour ne pas garder de trous */
document.addEventListener('visibilitychange', () => { if (!document.hidden && ws && ws.readyState === 1 && lastTick && now() - lastTick > 120) loadSymbol(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
fillSelects(); render(); connect(); setInterval(dollar, 600000);
