/* Moteur d'analyse : fonctions pures, sans regard vers le futur. Bougie = {t(s),o,h,l,c} */
(function (root) {
'use strict';
const ema = (v, n) => { const k = 2 / (n + 1), out = []; let e = null, s = 0;
  for (let i = 0; i < v.length; i++) { if (i < n) { s += v[i]; e = i === n - 1 ? s / n : null; } else e = v[i] * k + e * (1 - k); out.push(e); } return out; };
const wilder = (v, n) => { let a = null, s = 0; return v.map((x, i) => { if (i < n) { s += x; a = i === n - 1 ? s / n : null; } else a = (a * (n - 1) + x) / n; return a; }); };
const rsi = (c, n = 14) => { const g = [0], p = [0];
  for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g.push(Math.max(d, 0)); p.push(Math.max(-d, 0)); }
  const G = wilder(g, n), P = wilder(p, n);
  return G.map((x, i) => x === null ? null : P[i] === 0 ? (x === 0 ? 50 : 100) : 100 - 100 / (1 + x / P[i])); };
const trueRange = d => d.map((k, i) => i ? Math.max(k.h - k.l, Math.abs(k.h - d[i - 1].c), Math.abs(k.l - d[i - 1].c)) : k.h - k.l);
const atr = (d, n = 14) => wilder(trueRange(d), n);
function adx(d, n = 14) {
  const P = [0], M = [0];
  for (let i = 1; i < d.length; i++) { const u = d[i].h - d[i - 1].h, w = d[i - 1].l - d[i].l; P.push(u > w && u > 0 ? u : 0); M.push(w > u && w > 0 ? w : 0); }
  const T = wilder(trueRange(d), n), p = wilder(P, n), m = wilder(M, n);
  const dx = d.map((_, i) => { if (!T[i]) return 0; const a = 100 * p[i] / T[i], b = 100 * m[i] / T[i]; return a + b ? 100 * Math.abs(a - b) / (a + b) : 0; });
  return wilder(dx, n);
}
function macd(c) { const f = ema(c, 12), s = ema(c, 26); const line = c.map((_, i) => s[i] === null ? null : f[i] - s[i]);
  const first = line.findIndex(x => x !== null); const sig = first < 0 ? [] : ema(line.slice(first), 9);
  const signal = line.map((_, i) => first < 0 || i < first ? null : sig[i - first]);
  return { line, signal, hist: line.map((x, i) => signal[i] === null ? null : x - signal[i]) }; }
function bollinger(c, n = 20, k = 2) { return c.map((_, i) => { if (i < n - 1) return null; const w = c.slice(i - n + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n); return { m, u: m + k * sd, l: m - k * sd }; }); }

/* Pivots : un sommet en i n'est connu qu'à i+R (champ "at"). */
function pivots(d, L = 3, R = 3) {
  const out = [];
  for (let i = L; i < d.length - R; i++) {
    let H = true, Lo = true;
    for (let j = i - L; j <= i + R; j++) { if (j === i) continue; if (d[j].h > d[i].h || (j < i && d[j].h === d[i].h)) H = false; if (d[j].l < d[i].l || (j < i && d[j].l === d[i].l)) Lo = false; }
    if (H) out.push({ i, at: i + R, type: 'H', p: d[i].h });
    if (Lo) out.push({ i, at: i + R, type: 'L', p: d[i].l });
  }
  let lh = null, ll = null;
  for (const v of out) { if (v.type === 'H') { v.label = lh === null ? 'H' : v.p > lh ? 'HH' : 'LH'; lh = v.p; } else { v.label = ll === null ? 'L' : v.p > ll ? 'HL' : 'LL'; ll = v.p; } }
  return out;
}

/* Parcours unique : structure (BOS/CHoCH/MSS), balayages, derniers pivots connus à chaque bougie. */
function structure(d, pv, A) {
  const byAt = {}; pv.forEach(v => (byAt[v.at] = byAt[v.at] || []).push(v));
  const events = [], sweeps = [], blocks = [], state = []; let H = null, L = null, dir = 0;
  for (let i = 0; i < d.length; i++) {
    for (const v of byAt[i] || []) { if (v.type === 'H') H = { ...v, broken: false, swept: false }; else L = { ...v, broken: false, swept: false }; }
    const k = d[i];
    for (const [S, s] of [[H, 1], [L, -1]]) {
      if (!S || S.broken) continue;
      const beyond = s > 0 ? k.h > S.p : k.l < S.p, closed = s > 0 ? k.c > S.p : k.c < S.p;
      if (closed) {
        S.broken = true;
        const big = A[i] && Math.abs(k.c - k.o) > 1.2 * A[i];
        events.push({ i, from: S.i, p: S.p, dir: s, type: dir === -s ? (big ? 'MSS' : 'CHoCH') : 'BOS' }); dir = s;
        for (let j = i - 1; j >= Math.max(0, i - 10); j--) if ((d[j].c - d[j].o) * s < 0) { blocks.push({ i: j, born: i, dir: s, lo: d[j].l, hi: d[j].h }); break; }
      } else if (beyond && !S.swept) { S.swept = true; sweeps.push({ i, p: S.p, side: s > 0 ? 'BSL' : 'SSL', dir: -s }); }
    }
    state.push({ H: H && H.p, L: L && L.p, dir });
  }
  blocks.forEach(b => { b.end = null; for (let i = b.born + 1; i < d.length; i++) if (b.dir > 0 ? d[i].c < b.lo : d[i].c > b.hi) { b.end = i; break; } });
  return { events, sweeps, blocks, state };
}

function fvgs(d) {
  const out = [];
  for (let i = 2; i < d.length; i++) {
    let g = null;
    if (d[i].l > d[i - 2].h) g = { i: i - 1, born: i, dir: 1, lo: d[i - 2].h, hi: d[i].l };
    else if (d[i].h < d[i - 2].l) g = { i: i - 1, born: i, dir: -1, lo: d[i].h, hi: d[i - 2].l };
    if (!g) continue; g.end = null;
    for (let j = i + 1; j < d.length; j++) if (g.dir > 0 ? d[j].l <= g.lo : d[j].h >= g.hi) { g.end = j; break; }
    out.push(g);
  }
  return out;
}

function levels(pv, price, tol, max = 6) {
  const groups = [];
  [...pv.slice(-60)].sort((a, b) => a.p - b.p).forEach(v => { const g = groups[groups.length - 1];
    if (g && v.p - g.p <= tol) { g.p = (g.p * g.n + v.p) / (g.n + 1); g.n++; } else groups.push({ p: v.p, n: 1 }); });
  return groups.filter(g => g.n >= 2).sort((a, b) => Math.abs(a.p - price) - Math.abs(b.p - price)).slice(0, max).map(g => ({ ...g, type: g.p > price ? 'R' : 'S' }));
}
function equals(pv, tol) { const out = [];
  for (const t of ['H', 'L']) { const a = pv.filter(v => v.type === t).slice(-12);
    for (let i = 1; i < a.length; i++) if (Math.abs(a[i].p - a[i - 1].p) <= tol) out.push({ a: a[i - 1].i, b: a[i].i, p: (a[i].p + a[i - 1].p) / 2, type: t === 'H' ? 'EQH' : 'EQL' }); }
  return out; }

function pattern(d, i) {
  if (i < 1) return null; const k = d[i], p = d[i - 1], body = Math.abs(k.c - k.o), rng = k.h - k.l || 1e-9;
  const up = k.h - Math.max(k.o, k.c), dn = Math.min(k.o, k.c) - k.l;
  if (k.c > k.o && p.c < p.o && k.c >= p.o && k.o <= p.c) return { name: 'Englobante haussière', dir: 1 };
  if (k.c < k.o && p.c > p.o && k.c <= p.o && k.o >= p.c) return { name: 'Englobante baissière', dir: -1 };
  if (dn > 2 * body && dn > 0.55 * rng) return { name: 'Pin bar haussière (rejet bas)', dir: 1 };
  if (up > 2 * body && up > 0.55 * rng) return { name: 'Pin bar baissière (rejet haut)', dir: -1 };
  if (body < 0.1 * rng) return { name: 'Doji (indécision)', dir: 0 };
  return null;
}

function prepare(d) {
  const c = d.map(k => k.c), A = atr(d), pv = pivots(d);
  return { d, c, atr: A, pv, st: structure(d, pv, A), e20: ema(c, 20), e50: ema(c, 50), e200: ema(c, 200), rsi: rsi(c), adx: adx(d), macd: macd(c) };
}

/* Tendance à la bougie i, avec la liste des facteurs. score de -5 à +5 */
function trend(x, i = x.d.length - 1) {
  if (i < 0 || x.e50[i] === null || x.adx[i] === null) return { dir: 0, score: 0, label: 'Données insuffisantes', factors: [], ok: false };
  const f = []; let s = 0; const add = (v, t) => { if (v) { s += v; f.push((v > 0 ? '+ ' : '− ') + t); } };
  const c = x.c[i];
  add(c > x.e50[i] ? 1 : -1, 'prix ' + (c > x.e50[i] ? 'au-dessus' : 'sous') + ' la moyenne EMA50');
  if (x.e200[i] !== null) add(x.e50[i] > x.e200[i] ? 1 : -1, 'EMA50 ' + (x.e50[i] > x.e200[i] ? 'au-dessus' : 'sous') + ' l’EMA200');
  add(x.st.state[i].dir, 'dernière cassure de structure ' + (x.st.state[i].dir > 0 ? 'haussière' : 'baissière'));
  if (x.macd.hist[i] !== null) add(x.macd.hist[i] > 0 ? 1 : -1, 'MACD ' + (x.macd.hist[i] > 0 ? 'positif' : 'négatif'));
  add(x.rsi[i] > 55 ? 1 : x.rsi[i] < 45 ? -1 : 0, 'RSI à ' + x.rsi[i].toFixed(0));
  const dir = s >= 3 ? 1 : s <= -3 ? -1 : 0;
  let label = dir > 0 ? 'Haussière' : dir < 0 ? 'Baissière' : 'Latérale / indécise';
  if (x.adx[i] < 18) label = dir ? label + ' faible' : 'Latérale';
  if (dir && (c - x.e20[i]) * dir < 0) label += ', en correction';
  const ev = [...x.st.events].reverse().find(e => e.i <= i);
  if (ev && ev.type !== 'BOS' && i - ev.i < 10) label += ' (retournement possible)';
  return { dir, score: s, label, factors: f, ok: true };
}
const sentiment = avg => avg >= 3 ? 'Très haussier' : avg >= 1.5 ? 'Haussier' : avg > -1.5 ? 'Neutre' : avg > -3 ? 'Baissier' : 'Très baissier';

/* Index de la dernière bougie supérieure CLOSE au moment t */
function lastClosed(d, sec, t) { let lo = 0, hi = d.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (d[m].t + sec <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }

const STRATEGIES = { repli: 'Repli dans la tendance', sweep: 'Balayage de liquidité', cassure: 'Cassure de structure' };

/* Évalue la bougie CLOSE i. h = {x, sec} unité supérieure ; tfSec = durée de la bougie d'entrée. */
function evaluate(x, i, h, tfSec, strat = 'repli') {
  const none = (reason, extra) => ({ status: 'none', reason, ...extra });
  if (i < 60 || !x.atr[i]) return none('Historique insuffisant.');
  const k = x.d[i], a = x.atr[i], st = x.st.state[i];
  const hi = lastClosed(h.x.d, h.sec, k.t + tfSec), T = trend(h.x, hi);
  if (!T.ok) return none('Historique insuffisant sur l’unité supérieure.');
  if (!T.dir) return none('Pas de tendance claire sur l’unité supérieure : il vaut mieux attendre.');
  const s = T.dir, word = s > 0 ? 'haussier' : 'baissier';
  if (k.h - k.l > 3 * a) return none('Volatilité anormale sur la dernière bougie : attendre le retour au calme.');
  const bull = (k.c - k.o) * s > 0; let ready = false, trigger = false; const why = [];
  if (strat === 'repli') {
    if ((k.c - x.e20[i]) * s > 1.5 * a) return none('Marché ' + word + ', mais l’entrée est trop tardive (prix trop loin de l’EMA20).');
    let touched = false; for (let j = i - 3; j <= i; j++) if (s > 0 ? x.d[j].l <= x.e20[j] : x.d[j].h >= x.e20[j]) touched = true;
    ready = touched && (k.c - x.e50[i]) * s > -0.5 * a;
    trigger = ready && bull && (k.c - x.e20[i]) * s > 0 && (s > 0 ? k.c > x.d[i - 1].h : k.c < x.d[i - 1].l) && (s > 0 ? x.rsi[i] < 70 : x.rsi[i] > 30);
    why.push('Repli récent sur l’EMA20');
  } else if (strat === 'sweep') {
    const sw = x.st.sweeps.find(w => w.dir === s && w.i <= i && i - w.i <= 3);
    ready = !!sw; trigger = ready && bull && (s > 0 ? k.c > x.d[i - 1].h : k.c < x.d[i - 1].l);
    if (sw) why.push('Balayage ' + sw.side + ' puis rejet');
  } else {
    const ev = x.st.events.find(e => e.i === i && e.dir === s);
    ready = s > 0 ? st.H !== null && st.H - k.c < a : st.L !== null && k.c - st.L < a;
    trigger = !!ev && bull && Math.abs(k.c - ev.p) < a;
    if (ev) { why.push(ev.type + ' en clôture'); ready = true; }
  }
  if (!ready) return none('Marché ' + word + ', mais aucune configuration « ' + STRATEGIES[strat] + ' » pour le moment.');
  let ext = s > 0 ? Math.min(...x.d.slice(i - 6, i + 1).map(z => z.l)) : Math.max(...x.d.slice(i - 6, i + 1).map(z => z.h));
  const entry = trigger ? k.c : (s > 0 ? k.h : k.l);
  let sl = ext - s * 0.2 * a, risk = Math.abs(entry - sl);
  if (risk < a) { risk = a; sl = entry - s * risk; }
  if (risk > 3 * a) return none('Stop nécessaire trop éloigné (plus de 3 ATR) : risque disproportionné.');
  const pat = pattern(x.d, i); if (pat && pat.dir === s) why.push(pat.name);
  why.unshift('Unité supérieure ' + T.label.toLowerCase());
  return { status: trigger ? 'confirmed' : 'pending', dir: s, entry, sl, tp1: entry + s * risk, tp2: entry + s * 2 * risk, tp3: entry + s * 3 * risk, risk, t: k.t, atr: a, why, strat,
    cancel: (s > 0 ? 'Clôture sous ' : 'Clôture au-dessus de ') + 'le stop avant l’entrée, ou tendance supérieure qui change.',
    waitFor: trigger ? null : 'une bougie ' + (s > 0 ? 'haussière qui clôture au-dessus du sommet' : 'baissière qui clôture sous le creux') + ' précédent' };
}

function metrics(tr) {
  const n = tr.length, w = tr.filter(t => t.r > 0), l = tr.filter(t => t.r <= 0);
  const sum = a => a.reduce((s, t) => s + t.r, 0); let eq = 0, peak = 0, dd = 0; tr.forEach(t => { eq += t.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
  return { n, winRate: n ? w.length / n : 0, pf: sum(l) ? sum(w) / -sum(l) : (w.length ? Infinity : 0), dd, avgWin: w.length ? sum(w) / w.length : 0, avgLoss: l.length ? sum(l) / l.length : 0, exp: n ? sum(tr) / n : 0, total: sum(tr), tp1: n ? tr.filter(t => t.hit1).length / n : 0 };
}
function wilson(p, n) { if (!n) return [0, 1]; const z = 1.96, q = 1 + z * z / n, m = p + z * z / (2 * n), e = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [Math.max(0, (m - e) / q), Math.min(1, (m + e) / q)]; }
function session(t) { const h = new Date(t * 1000).getUTCHours(); return h < 7 ? 'Asie (00-07 UTC)' : h < 13 ? 'Londres (07-13 UTC)' : h < 17 ? 'Londres + New York (13-17 UTC)' : h < 21 ? 'New York (17-21 UTC)' : 'Fin de journée (21-24 UTC)'; }

/* Filtre sélectif (v2.2) : conditions supplémentaires ; renvoie la liste des conditions non remplies. */
function filter(x, i, g) {
  const out = [];
  if (!(x.adx[i] >= 20)) out.push('marché sans élan (ADX sous 20)');
  const own = trend(x, i); if (own.ok && own.dir === -g.dir) out.push('unité d’entrée contraire à la tendance supérieure');
  if (x.e200[i] !== null && (x.c[i] - x.e200[i]) * g.dir <= 0) out.push('prix du mauvais côté de l’EMA200');
  return out;
}

/* Score de qualité : confirmations connues à la clôture de la bougie i (aucun regard vers le futur). */
function quality(x, i, h, tfSec, g) {
  const s = g.dir, T = trend(h.x, lastClosed(h.x.d, h.sec, x.d[i].t + tfSec)), own = trend(x, i), pat = pattern(x.d, i);
  const lv = levels(x.pv.filter(p => p.at <= i), g.entry, 0.5 * x.atr[i], 12);
  const checks = [
    ['Tendance supérieure forte', T.score * s >= 4],
    ['Unité d’entrée dans le même sens', own.dir === s],
    ['Marché avec élan (ADX 20 ou plus)', x.adx[i] >= 20],
    ['Bon côté de l’EMA200', x.e200[i] !== null && (x.c[i] - x.e200[i]) * s > 0],
    ['MACD dans le sens', x.macd.hist[i] !== null && x.macd.hist[i] * s > 0],
    ['Bougie de confirmation', !!pat && pat.dir === s],
    ['Voie libre jusqu’à 1R', !lv.some(l => (l.p - g.entry) * s > 0 && (l.p - g.entry) * s < g.risk)]
  ];
  return { score: checks.filter(c => c[1]).length, max: checks.length, checks };
}

/* Suivi réel d'un signal enregistré. pending = ordre à déclencher dans les 6 bougies.
   Cas ambigu dans une même bougie : on compte la perte. */
function track(p, d, maxBars = 96) {
  let filled = !p.pending, n = 0, w = 0; const s = p.dir;
  for (const k of d) {
    if (k.t <= p.t) continue;
    const sl = s > 0 ? k.l <= p.sl : k.h >= p.sl;
    const lost = () => ({ done: true, result: 'SL', r: ((s > 0 ? Math.min(p.sl, k.o) : Math.max(p.sl, k.o)) - p.entry) * s / p.risk });
    if (!filled) {
      w++;
      if (s > 0 ? k.h >= p.trig : k.l <= p.trig) { filled = true; if (sl) return { done: true, result: 'SL', r: -1 }; continue; }
      if (sl) return { done: true, result: 'Annulé', r: null };
      if (w >= 6) return { done: true, result: 'Non déclenché', r: null };
      continue;
    }
    n++;
    if (sl) return lost();
    if (s > 0 ? k.h >= p.tp : k.l <= p.tp) return { done: true, result: 'TP', r: p.rr };
    if (n >= maxBars) return { done: true, result: 'Expiré', r: (k.c - p.entry) * s / p.risk };
  }
  return { done: false, filled };
}

/* Simulation : entrée à l'ouverture suivante, coûts inclus, SL prioritaire si SL et TP dans la même bougie.
   Niveaux figés à l'entrée, une seule position à la fois. "open" = position encore en cours. */
function simulate(x, h, tfSec, o = {}) {
  const strat = o.strat || 'repli', spread = o.spread || 0, slip = o.slippage || 0, rr = o.rr || 2, maxBars = o.maxBars || 96, trades = [];
  let open = null;
  for (let i = 200; i < x.d.length; i++) {
    const g = evaluate(x, i, h, tfSec, strat); if (g.status !== 'confirmed') continue;
    if (o.strict && filter(x, i, g).length) continue;
    const next = i + 1 < x.d.length ? x.d[i + 1].o : o.nextOpen; if (next === undefined) break;
    const s = g.dir, entry = next + s * (spread + slip), risk = (entry - g.sl) * s;
    if (risk <= 0) continue;
    const tp = entry + s * rr * risk, one = entry + s * risk; let r = null, hit1 = false, j = i + 1; const q = quality(x, i, h, tfSec, g).score;
    for (; j < x.d.length; j++) { const k = x.d[j];
      if (s > 0 ? k.l <= g.sl : k.h >= g.sl) { const fill = s > 0 ? Math.min(g.sl, k.o) : Math.max(g.sl, k.o); r = (fill - entry) * s / risk - slip / risk; break; } /* gap : sortie à l'ouverture */
      if (s > 0 ? k.h >= one : k.l <= one) hit1 = true;
      if (s > 0 ? k.h >= tp : k.l <= tp) { r = rr; break; }
      if (j - i >= maxBars) { r = (k.c - entry) * s / risk; break; } }
    if (r === null) { open = { t: x.d[i].t, dir: s, entry, sl: g.sl, tp1: one, tp, rr, risk, atr: g.atr, why: g.why }; break; } /* encore ouverte : hors statistiques */
    trades.push({ t: x.d[i].t, dir: s, r, hit1, bars: j - i, session: session(x.d[i].t), q }); i = j;
  }
  return { trades, open };
}
const backtest = (x, h, tfSec, o) => simulate(x, h, tfSec, o).trades;

/* Validation : au moins 30 trades ET espérance positive sur la première comme sur la seconde moitié. */
function validate(tr) {
  const n = tr.length, half = Math.floor(n / 2), m = metrics(tr), old = metrics(tr.slice(0, half)), recent = metrics(tr.slice(half));
  const ok = n >= 30 && old.exp > 0 && recent.exp > 0;
  const reason = n < 30 ? 'seulement ' + n + ' trades passés (30 minimum)' : ok ? '' : 'pas rentable de façon régulière (espérance ' + old.exp.toFixed(2) + ' R puis ' + recent.exp.toFixed(2) + ' R)';
  return { ok, reason, m, ci: wilson(m.winRate, n) };
}

/* Suivi d'une position figée à partir des bougies postérieures au signal. */
function follow(p, d, maxBars = 96) {
  let hit1 = false, n = 0;
  for (const k of d) {
    if (k.t <= p.t) continue; n++;
    if (p.dir > 0 ? k.l <= p.sl : k.h >= p.sl) return { done: true, result: 'SL', r: -1, hit1 };
    if (p.dir > 0 ? k.h >= p.tp1 : k.l <= p.tp1) hit1 = true;
    if (p.dir > 0 ? k.h >= p.tp : k.l <= p.tp) return { done: true, result: 'TP', r: p.rr, hit1 };
    if (n >= maxBars) return { done: true, result: 'Expirée', r: (k.c - p.entry) * p.dir / p.risk, hit1 };
  }
  return { done: false, hit1 };
}

/* Fréquence historique : quand la tendance était "dir", le prix a-t-il atteint +1 ATR avant -1 ATR en H bougies ? */
function frequency(x, dir, H = 20) {
  let up = 0, down = 0, none = 0;
  for (let i = 200; i < x.d.length - H; i += H) {
    if (trend(x, i).dir !== dir) continue;
    const c = x.c[i], a = x.atr[i]; let res = 0;
    for (let j = i + 1; j <= i + H; j++) { const u = x.d[j].h >= c + a, w = x.d[j].l <= c - a; if (u || w) { res = u && w ? 0 : u ? 1 : -1; break; } }
    res > 0 ? up++ : res < 0 ? down++ : none++;
  }
  return { up, down, none, n: up + down + none };
}

/* Risque : valeur en USD d'un mouvement de 1.0 pour 1 lot = contract * conv */
function position(p) {
  const dist = Math.abs(p.entry - p.sl), perLot = dist * p.contract * p.conv, budget = p.balance * p.riskPct / 100;
  if (!(dist > 0 && perLot > 0 && p.balance > 0)) return null;
  const lot = Math.floor(budget / perLot / p.minLot + 1e-9) * p.minLot, ok = lot >= p.minLot - 1e-12;
  const use = ok ? lot : p.minLot, loss = use * perLot;
  return { ok, lot: ok ? +lot.toFixed(4) : 0, budget, loss, lossPct: 100 * loss / p.balance, gain: p.tp ? Math.abs(p.tp - p.entry) * p.contract * p.conv * use : null,
    rr: p.tp ? Math.abs(p.tp - p.entry) / dist : null, margin: use * p.contract * p.entry * p.conv / p.leverage, unit: use * p.contract * p.conv, minBalance: p.minLot * perLot * 100 / p.riskPct };
}
function aggregateWeek(d) { const out = []; for (const k of d) { const w = Math.floor((k.t / 86400 + 3) / 7) * 7 * 86400 - 3 * 86400, l = out[out.length - 1];
  if (l && l.t === w) { l.h = Math.max(l.h, k.h); l.l = Math.min(l.l, k.l); l.c = k.c; } else out.push({ t: w, o: k.o, h: k.h, l: k.l, c: k.c }); } return out; }

const api = { ema, rsi, atr, adx, macd, bollinger, pivots, structure, fvgs, levels, equals, pattern, prepare, trend, sentiment, lastClosed, evaluate, filter, simulate, backtest, validate, follow, quality, track, metrics, wilson, session, frequency, position, aggregateWeek, STRATEGIES };
if (typeof module !== 'undefined') module.exports = api; else root.Engine = api;
})(this);
