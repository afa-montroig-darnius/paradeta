'use strict';
/*
 * Paradeta AFA — app del mòbil.
 *
 * Com funciona:
 *  - Cada cosa que es fa (una venda, una anul·lació, el canvi inicial...) és una «operació» amb un id únic.
 *    Es guarda primer al mòbil (la «cua») i s'envia al full de Google quan hi ha connexió.
 *  - El full no accepta mai dues vegades la mateixa operació, així que reenviar no duplica res.
 *  - L'estoc i els totals no es guarden: es calculen a partir dels productes i de les operacions
 *    (les del full més les que encara són a la cua).
 */

// ---------- Utilitats ----------
const $ = s => document.querySelector(s);
const eur = c => ((c || 0) / 100).toLocaleString('ca-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const parseEur = v => { const s = String(v == null ? '' : v).trim().replace(/\s|€/g, '').replace(',', '.'); if (!s) return null; const n = parseFloat(s); return isNaN(n) ? null : Math.round(n * 100); };
const hhmm = iso => new Date(iso).toLocaleTimeString('ca-ES', { hour: '2-digit', minute: '2-digit' });
const dataCurta = iso => iso ? new Date(iso).toLocaleDateString('ca-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const suma = a => a.reduce((x, y) => x + y, 0);
// Per ordre alfabètic; si només canvia la mida del final («Flor de Nadal gran / petita / mini»), de més gran a més petit
const MIDES = { gran: 1, grans: 1, gros: 1, grossa: 1, 'mitjà': 2, mitjana: 2, petit: 3, petita: 3, petits: 3, petites: 3, mini: 4 };
const midaDe = nom => { const m = nom.trim().match(/^(.*\S)\s+(\S+)$/), r = m && MIDES[m[2].toLowerCase()]; return r ? [m[1], r] : [nom, 0]; };
const alfa = arr => [...arr].sort((a, b) => { const [x, i] = midaDe(a.nom), [y, j] = midaDe(b.nom); return x.localeCompare(y, 'ca', { sensitivity: 'base' }) || i - j; });
const perData = (a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
const nouId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const euroText = c => c == null ? '' : (c / 100).toFixed(2).replace('.', ',');
// Les categories, en l'ordre de config.js (les altres, al final i en l'ordre del full)
const ordenaCategories = cs => { const o = (window.ORDRE_CATEGORIES || []).map(c => c.toLowerCase()), pos = c => { const i = o.indexOf(c.toLowerCase()); return i < 0 ? 999 : i; }; const ini = cs.slice(); return cs.sort((a, b) => pos(a) - pos(b) || ini.indexOf(a) - ini.indexOf(b)); };
const alWebApp = (M, c) => !((M.d.paradeta && M.d.paradeta.senseWeb) || []).some(x => x.toLowerCase() === c.toLowerCase());
const de = nom => (/^[aeiouàèéíòóúh]/i.test(nom) ? "d'" : 'de ') + nom; // «d'Alan», «de Joan»

const LS = {
  get(k, def) { try { const v = localStorage.getItem('pa.' + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
  set(k, v) { try { localStorage.setItem('pa.' + k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem('pa.' + k); } catch (e) {} }
};

const DEMO = !window.PARADETA_API;

// ---------- Estat ----------
const S = {
  clau: LS.get('clau', null),
  admin: LS.get('admin', null),
  paradeta: LS.get('paradeta', null),
  llista: LS.get('paradetes', []),
  dades: null,
  cua: LS.get('cua', []),
  xarxa: 'ok',               // ok | enviant | error
  demoSenseXarxa: false,
  vista: 'venda', tab: null, cistella: {}, cistellaOberta: false,
  reserva: null,             // referència de la reserva que s'està recollint (p. ex. «R14»)
  dispositiu: LS.get('dispositiu', null),
  canviDemanat: false,
  carcassa: false
};
if (!S.dispositiu) { S.dispositiu = 'M' + Math.random().toString(36).slice(2, 7); LS.set('dispositiu', S.dispositiu); }
if (S.paradeta) S.dades = LS.get('cache.' + S.paradeta, null);

// La cistella guarda {clau: quantitat}. La clau és l'id del producte o, si és de preu lliure, «id@preu en cèntims».
const prodDe = k => k.split('@')[0];
const preuDe = (k, p) => k.indexOf('@') >= 0 ? Number(k.split('@')[1]) : p.preu;

// ---------- Comunicació amb el full ----------
async function crida(p) {
  const cos = Object.assign({ clau: S.admin || S.clau }, p);
  if (DEMO) {
    if (S.demoSenseXarxa) throw new Error('sense connexió');
    await new Promise(r => setTimeout(r, 200));
    return JSON.parse(JSON.stringify(window.demoServidor(cos)));
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(window.PARADETA_API, { method: 'POST', body: JSON.stringify(cos), signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

let sincronitzant = false, repetir = false;
async function sincronitza() {
  if (!S.clau || !S.paradeta) return;
  if (sincronitzant) { repetir = true; return; } // en acabar, en farà una altra
  sincronitzant = true;
  repetir = false;
  if (S.cua.length) { S.xarxa = 'enviant'; pintaEstat(); }
  let mesCua = false;
  try {
    let d = null;
    if (S.cua.length) {
      const lot = S.cua.slice(0, 40);
      const r = await crida({ accio: 'enviar', operacions: lot, paradeta: S.paradeta, ambDades: true });
      if (!r.ok) throw r;
      // les rebudes i les que el full ha rebutjat per mal fetes surten de la cua
      const fora = new Set(r.rebudes.concat((r.errors || []).map(e => e.id)));
      S.cua = S.cua.filter(o => !fora.has(o.id));
      LS.set('cua', S.cua);
      if (r.errors && r.errors.length) console.warn('Operacions rebutjades pel full', r.errors);
      mesCua = S.cua.length > 0;
      d = r.dades || null;
    }
    if (!d) d = await crida({ accio: 'dades', paradeta: S.paradeta });
    if (!d.ok) throw d;
    S.dades = d;
    S.llista = d.paradetes;
    LS.set('cache.' + S.paradeta, d);
    LS.set('paradetes', d.paradetes);
    S.xarxa = 'ok';
  } catch (e) {
    if (e && e.error === 'contrasenya') {
      if (S.admin && S.admin !== S.clau) { S.admin = null; LS.del('admin'); toast('La contrasenya d\'administració ha canviat'); }
      else { surt(true); return; }
    }
    S.xarxa = 'error';
  } finally {
    sincronitzant = false;
    render();
  }
  if ((mesCua || repetir) && S.xarxa !== 'error') sincronitza();
}

function afegeixOp(op) {
  Object.assign(op, { id: nouId(), paradeta: S.paradeta, ts: new Date().toISOString(), dispositiu: S.dispositiu });
  S.cua.push(op);
  LS.set('cua', S.cua);
  render();
  sincronitza();
  return op;
}

// ---------- Model: tot el que es veu, calculat a partir dels moviments ----------
function model() {
  const d = S.dades;
  if (!d || !d.paradeta) return null;
  const provs = {};
  (d.proveidors || []).forEach(p => { provs[p.nom] = p; });
  const productes = d.productes.map(p => Object.assign({}, p));
  const pendents = S.cua.filter(o => o.paradeta === S.paradeta);
  pendents.filter(o => o.tipus === 'producte').forEach(o => {
    if (productes.some(p => p.id === o.producte.id)) return;
    const p = Object.assign({ inicial: 0 }, o.producte);
    const pv = provs[p.proveidor];
    if (d.admin || d.costos) p.cost = pv && pv.descompte != null ? Math.round(p.preu * (1 - pv.descompte / 100)) : null;
    productes.push(p);
  });
  const vistes = new Set(d.moviments.map(m => m.op));
  let movs = d.moviments.slice();
  pendents.filter(o => o.tipus !== 'producte' && !vistes.has(o.id)).forEach(o => {
    try { movs = movs.concat(Nucli.filesDeOperacio(o).map(Nucli.objecteDeFila)); } catch (e) {}
  });

  const anul = new Set(movs.filter(m => m.tipus === 'anulacio').map(m => m.ref));
  const vendes = [], perOp = {};
  movs.filter(m => m.tipus === 'venda').forEach(m => {
    let v = perOp[m.op];
    if (!v) { v = perOp[m.op] = { op: m.op, ts: m.ts, ref: m.ref, pendent: m.pendent || '', linies: [], total: 0, anulada: anul.has(m.op) }; vendes.push(v); }
    v.linies.push(m);
    v.total += m.import || 0;
  });
  vendes.sort(perData);
  // Vendes pendents de pagar: la persona s'endu el producte i paga més tard (llavors es fa un «cobrament»)
  movs.filter(m => m.tipus === 'cobrament').forEach(m => { if (perOp[m.ref]) perOp[m.ref].cobrada = m; });
  const perCobrar = vendes.filter(v => v.pendent && !v.anulada && !v.cobrada);
  const totalPendent = suma(perCobrar.map(v => v.total));
  const venutsParada = {}, ingresParada = {};
  vendes.filter(v => !v.anulada).forEach(v => v.linies.forEach(l => {
    venutsParada[l.producte] = (venutsParada[l.producte] || 0) + l.quantitat;
    ingresParada[l.producte] = (ingresParada[l.producte] || 0) + (l.import || 0);
  }));

  const sortides = {}, retorns = {}, diners = [];
  let retornat = false;
  movs.forEach(m => {
    if (m.tipus === 'sortida' && m.producte) sortides[m.producte] = (sortides[m.producte] || 0) + m.quantitat;
    if (m.tipus === 'retorn') { retornat = true; if (m.producte) retorns[m.producte] = (retorns[m.producte] || 0) + m.quantitat; }
    if (m.tipus === 'diners') diners.push(m);
  });
  const ultim = t => movs.filter(m => m.tipus === t).sort(perData).pop();
  const canvi = ultim('canvi'), recompte = ultim('recompte');
  const canviDetall = canvi ? canvi.nom : '', recompteDetall = recompte ? recompte.nom : '';

  // reserves del web: l'estat (pendent, recollida, anul·lada) inclou el que encara és a la cua
  const reserves = Nucli.estatReserves(JSON.parse(JSON.stringify(d.reserves || [])), movs);
  const resPendents = reserves.filter(r => r.estat === 'pendent');
  const reservat = {};
  resPendents.forEach(r => r.linies.forEach(l => { reservat[l.producte] = (reservat[l.producte] || 0) + l.quantitat; }));

  productes.forEach(p => {
    p.reservat = reservat[p.id] || 0;
    const sp = venutsParada[p.id] || 0, so = sortides[p.id] || 0, re = retorns[p.id] || 0;
    p.venutsParada = sp;
    p.alFora = retornat ? 0 : so;
    p.venutsFora = retornat ? so - re : 0;
    p.queda = p.inicial - sp - so + re;
    p.venuts = sp + p.venutsFora;
    // el que s'ha cobrat de veritat (amb preu lliure, cada unitat pot tenir un preu diferent)
    p.ingres = (ingresParada[p.id] || 0) + p.venutsFora * p.preu;
  });
  const categories = [];
  productes.forEach(p => { if (!categories.includes(p.categoria)) categories.push(p.categoria); });
  ordenaCategories(categories);
  // una categoria és amagada si tots els seus productes ho són
  const amagades = categories.filter(c => productes.filter(p => p.categoria === c).every(p => p.amagat));
  const visibles = categories.filter(c => !amagades.includes(c));
  const ambMoviments = new Set(movs.map(m => m.producte).filter(Boolean));

  const totalVendes = suma(vendes.filter(v => !v.anulada).map(v => v.total));
  const totalDiners = suma(diners.map(m => m.import || 0));
  return {
    d, provs, productes, categories, amagades, visibles, ambMoviments, vendes, reserves, resPendents, sortides, retorns, retornat, diners,
    canvi: canvi ? canvi.import : null, recompte: recompte ? recompte.import : null, canviDetall, recompteDetall,
    totalVendes, totalDiners, perCobrar, totalPendent,
    // el que hi hauria d'haver a la caixa: el que no s'ha pagat encara no hi és
    esperat: (canvi ? canvi.import : 0) + totalVendes - totalPendent + totalDiners,
    fora: d.paradeta.fora,
    foraUnitats: retornat ? 0 : suma(Object.values(sortides)),
    foraDeu: retornat ? suma(productes.map(p => p.venutsFora * p.preu)) : 0
  };
}

function liquidacions(M) {
  const g = {};
  M.productes.forEach(p => {
    const k = p.proveidor || 'Sense proveïdor';
    const x = g[k] || (g[k] = { nom: k, pagar: 0, faltenCost: 0, tornar: 0, retorna: M.provs[k] ? M.provs[k].retorna : !!p.proveidor });
    if (p.venuts) { if (p.cost == null) x.faltenCost++; else x.pagar += p.venuts * p.cost; }
    x.tornar += Math.max(0, p.queda);
  });
  return Object.values(g).sort((a, b) => a.nom.localeCompare(b.nom, 'ca'));
}

// ---------- Icones ----------
const ICONES = {
  venda: '<svg viewBox="0 0 24 24"><path d="M3 4h2l2.3 10.6a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 1.9-1.4L21 8H6.1"/><circle cx="10" cy="20" r="1.2"/><circle cx="17" cy="20" r="1.2"/></svg>',
  totals: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>',
  resum: '<svg viewBox="0 0 24 24"><path d="M3 21h18"/><path d="M6 17v-5M11 17V6M16 17v-8"/></svg>',
  planta: '<svg viewBox="0 0 24 24"><path d="M5 20c0-8.5 6-15 15-15 0 9-6.5 15-15 15z"/><path d="M5 20l8-8"/></svg>',
  llibre: '<svg viewBox="0 0 24 24"><path d="M4 19.5V5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2z"/><path d="M8 7h8"/></svg>',
  joc: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1"/><circle cx="15" cy="9" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="9" cy="15" r="1"/><circle cx="15" cy="15" r="1"/></svg>',
  altre: '<svg viewBox="0 0 24 24"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/></svg>',
  avall: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>'
};
function iconaCategoria(c) {
  const l = c.toLowerCase();
  if (/llibre|poem|conte|còmic|comic|revista/.test(l)) return ICONES.llibre;
  if (/plant|flor|ros|arbre|avet|verd/.test(l)) return ICONES.planta;
  if (/joc|jugar|puzzle|trencaclosques/.test(l)) return ICONES.joc;
  return ICONES.altre;
}

// ---------- Pintar ----------
function render() {
  const arrel = $('#arrel');
  if (!S.clau) { S.carcassa = false; arrel.innerHTML = vLogin(); return; }
  if (!S.carcassa) {
    arrel.innerHTML = `${DEMO ? '<div class="demo">Mode demo: les dades només es guarden en aquest mòbil.</div>' : ''}
      <div class="app">
        <header>
          <div class="hrow"><img class="logo" src="logo.png" alt="AFA Escola Mont-roig-Darnius"><button class="sync" id="sync" onclick="tocaEstat()"></button></div>
          <div class="evtwrap"><button class="evt" id="evt" onclick="triaParadeta()"></button></div>
        </header>
        <main id="main"></main>
      </div>
      <div class="cartbar" id="cartbar"></div>
      <nav><div class="in" id="nav"></div></nav>`;
    S.carcassa = true;
  }
  pintaEstat();
  $('#evt').innerHTML = `${esc(S.paradeta || 'Tria una paradeta')}${ICONES.avall}`;
  $('#nav').innerHTML = [['venda', 'Venda'], ['totals', 'Totals'], ['resum', 'Resum']]
    .map(([k, l]) => `<button class="${S.vista === k ? 'on' : ''}" onclick="ves('${k}')"><span class="ic">${ICONES[k]}</span>${l}</button>`).join('');
  const M = model();
  const titol = { venda: 'Venda', totals: 'Totals', resum: 'Resum' }[S.vista];
  $('#main').innerHTML = `<h2 class="ptitle">${titol}</h2>` + (M ? ({ venda: vVenda, totals: vTotals, resum: vResum })[S.vista](M) : vSenseDades());
  pintaCistella(M);
  if (M && S.vista === 'venda' && M.canvi == null && M.productes.length && !S.canviDemanat && !$('#overlay').innerHTML) {
    S.canviDemanat = true;
    canviSheet();
  }
}

function pintaEstat() {
  const el = $('#sync');
  if (!el) return;
  const n = S.cua.length;
  let cls = 'ok', t = 'Tot enviat';
  if (S.xarxa === 'enviant' && n) { cls = 'busy'; t = `Enviant ${n}…`; }
  else if (n) { cls = 'off'; t = `Sense connexió · ${n} pendent${n === 1 ? '' : 's'}`; }
  else if (S.xarxa === 'error') { cls = 'off'; t = 'Sense connexió'; }
  if (DEMO && S.demoSenseXarxa && !n) { cls = 'off'; t = 'Sense connexió'; }
  el.className = 'sync ' + cls;
  el.textContent = t;
}

function tocaEstat() {
  if (DEMO) {
    S.demoSenseXarxa = !S.demoSenseXarxa;
    toast(S.demoSenseXarxa ? 'Demo: simulant que no hi ha connexió' : 'Demo: torna a haver-hi connexió');
    if (S.demoSenseXarxa) { S.xarxa = 'error'; render(); } else sincronitza();
    return;
  }
  toast('Tornant a provar…');
  sincronitza();
}

function ves(v) { S.vista = v; S.cistellaOberta = false; render(); scrollTo(0, 0); }
function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 2600); }
function tanca() { $('#overlay').innerHTML = ''; }
function sheet(html) { $('#overlay').innerHTML = `<div class="sheet" onclick="if(event.target===this)tanca()"><div class="pane">${html}</div></div>`; }

function vSenseDades() {
  if (!S.paradeta) return `<div class="panel empty"><b>Encara no hi ha cap paradeta</b><p class="muted">${S.dades && S.dades.admin || S.admin ? 'Crea-la tocant el botó de dalt.' : 'L\'ha de crear l\'administració.'}</p></div>`;
  if (S.dades && !S.dades.paradeta) return `<div class="panel empty"><b>No trobo «${esc(S.paradeta)}»</b><p class="muted">Potser li han canviat el nom al full. Tria-la de nou tocant el botó de dalt.</p></div>`;
  if (S.xarxa === 'error') return `<div class="panel empty"><b>Cal connexió</b><p class="muted">El primer cop que s'obre una paradeta en aquest mòbil cal connexió per carregar els productes.</p></div>`;
  return `<div class="panel empty"><p class="muted">Carregant…</p></div>`;
}

// ---------- Entrar ----------
function vLogin() {
  return `<div class="login"><img class="logo" src="logo.png" alt="AFA Escola Mont-roig-Darnius">
    <h1>Paradeta AFA</h1><p class="muted">Escriu la contrasenya de la paradeta.</p>
    <form onsubmit="entra(event)">
      <input type="password" id="pw" autocomplete="current-password" placeholder="Contrasenya">
      <div class="err" id="err"></div>
      <button class="btn pri full">Entrar</button>
    </form>
    ${DEMO ? '<p class="foot-note">Mode demo: la contrasenya és «paradeta», o «administracio» per a l\'administració.</p>' : ''}</div>`;
}
async function entra(e) {
  e.preventDefault();
  const v = $('#pw').value.trim();
  if (!v) return;
  $('#err').textContent = 'Comprovant…';
  try {
    const r = await crida({ accio: 'hola', clau: v });
    if (!r.ok) { $('#err').textContent = r.error === 'contrasenya' ? 'Contrasenya incorrecta' : r.error; return; }
    S.clau = v; LS.set('clau', v);
    if (r.admin) { S.admin = v; LS.set('admin', v); }
    S.llista = r.paradetes; LS.set('paradetes', r.paradetes);
    if (!S.paradeta || !r.paradetes.some(p => p.nom === S.paradeta)) {
      S.paradeta = r.paradetes.length ? r.paradetes[r.paradetes.length - 1].nom : null;
      LS.set('paradeta', S.paradeta);
    }
    S.dades = S.paradeta ? LS.get('cache.' + S.paradeta, null) : null;
    render();
    sincronitza();
  } catch (err) {
    $('#err').textContent = 'Cal connexió per entrar el primer cop.';
  }
}
function surt(perContrasenya) {
  if (!perContrasenya && S.cua.length && !confirm(`Hi ha ${S.cua.length} operacions sense enviar. Si tanques la sessió es perdran. Vols tancar-la igualment?`)) return;
  ['clau', 'admin', 'cua'].forEach(k => LS.del(k));
  Object.assign(S, { clau: null, admin: null, cua: [], cistella: {}, xarxa: 'ok' });
  tanca();
  render();
  if (perContrasenya) toast('La contrasenya ha canviat. Torna a entrar.');
}

// ---------- Paradetes ----------
function triaParadeta() {
  const admin = S.dades ? S.dades.admin : !!S.admin;
  sheet(`<h2>Paradetes</h2>
    ${S.llista.length ? `<div class="panel">${[...S.llista].reverse().map(p => `<button class="pick r" onclick="canviaParadeta(this.dataset.nom)" data-nom="${esc(p.nom)}">
      <span><b>${esc(p.nom)}</b>${p.data ? `<br><span class="muted">${esc(dataCurta(p.data))}</span>` : ''}</span>
      <span class="check">${p.nom === S.paradeta ? '✓' : ''}</span></button>`).join('')}</div>` : '<p class="muted">Encara no n\'hi ha cap.</p>'}
    <div class="row" style="margin-top:14px"><button class="btn sec" onclick="tanca()">Tancar</button>${admin ? '<button class="btn pri" onclick="novaParadeta()">+ Nova paradeta</button>' : ''}</div>
    <p class="foot-note">Cada paradeta té els seus productes, vendes i caixa. Les d'anys anteriors es poden tornar a obrir per consultar-les.</p>`);
}
function canviaParadeta(nom) {
  S.paradeta = nom; LS.set('paradeta', nom);
  S.dades = LS.get('cache.' + nom, null);
  Object.assign(S, { cistella: {}, cistellaOberta: false, tab: null, canviDemanat: false, vista: 'venda' });
  tanca(); render(); sincronitza();
}
function novaParadeta() {
  sheet(`<h2>Nova paradeta</h2>
    <label class="micro" for="pn">Nom</label><input type="text" id="pn" placeholder="p. ex. Sant Jordi 2027">
    <label class="micro" for="pd">Data</label><input type="date" id="pd">
    <label class="micro" for="pf">Qui ven fora de la parada (opcional)</label><input type="text" id="pf" placeholder="p. ex. Alan">
    <label class="micro" for="pc">Copiar els productes de</label>
    <select id="pc"><option value="">Cap (els posaré al full)</option>${[...S.llista].reverse().map(p => `<option>${esc(p.nom)}</option>`).join('')}</select>
    <div class="err" id="perr"></div>
    <div class="row"><button class="btn sec" onclick="triaParadeta()">Enrere</button><button class="btn pri" onclick="creaParadeta()">Crear</button></div>
    <p class="foot-note">Si copies els productes, es copien els noms i els preus. Les quantitats les poses després al full.</p>`);
  $('#pn').focus();
}
async function creaParadeta() {
  const nom = $('#pn').value.trim();
  if (!nom) { $('#perr').textContent = 'Falta el nom'; return; }
  $('#perr').textContent = 'Creant…';
  try {
    const r = await crida({ accio: 'novaParadeta', nom, data: $('#pd').value, fora: $('#pf').value.trim(), copiarDe: $('#pc').value });
    if (!r.ok) { $('#perr').textContent = r.error; return; }
    S.llista = r.paradetes; LS.set('paradetes', r.paradetes);
    canviaParadeta(nom);
    toast(r.copiats ? `Paradeta creada amb ${r.copiats} productes` : 'Paradeta creada');
  } catch (e) {
    $('#perr').textContent = 'Cal connexió per crear una paradeta.';
  }
}

// ---------- VENDA ----------
function vVenda(M) {
  if (!M.productes.length) return `<div class="panel empty"><b>Encara no hi ha productes</b><p class="muted">Afegeix-los a la pestanya «Productes» del full de Google, amb el nom d'aquesta paradeta a la columna «Paradeta».</p></div>`;
  if (!M.visibles.length) return `<div class="panel empty"><b>Totes les categories estan amagades</b><p class="muted">Es tornen a mostrar des de Resum › Categories, amb la contrasenya d'administració.</p></div>`;
  if (!M.visibles.includes(S.tab)) S.tab = M.visibles[0];
  let h = M.reserves.length
    ? `<button class="resbar" onclick="reservesSheet()"><span><b>Reserves</b> <span class="muted">· ${M.resPendents.length ? `${M.resPendents.length} per recollir` : 'totes recollides'}</span></span>${ICONES.avall}</button>`
    : '';
  h += M.visibles.length > 1
    ? `<div class="seg">${M.visibles.map((c, i) => `<button class="${S.tab === c ? 'on' : ''}" onclick="S.tab=this.dataset.c;render()" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>`
    : '';
  // Cercador: busca a totes les categories que es venen (sense accents ni majúscules)
  h += `<div class="cerca"><input type="search" id="cv" placeholder="Cerca un producte" autocomplete="off" value="${esc(S.cerca || '')}" oninput="S.cerca=this.value;pintaGraella()">${S.cerca ? '<button class="x" aria-label="Esborrar la cerca" onclick="S.cerca=\'\';render()">×</button>' : ''}</div>`;
  return h + `<div id="graella">${graella(M)}</div>`;
}
function pintaGraella() {
  const M = model(), el = $('#graella');
  if (!M || !el) return;
  el.innerHTML = graella(M);
  const x = document.querySelector('.cerca .x');
  if (!S.cerca && x) x.remove();
  if (S.cerca && !x) $('.cerca').insertAdjacentHTML('beforeend', '<button class="x" aria-label="Esborrar la cerca" onclick="S.cerca=\'\';render()">×</button>');
}
function graella(M) {
  const q = normal((S.cerca || '').trim());
  const llista = q
    ? alfa(M.productes.filter(p => !M.amagades.includes(p.categoria) && !p.amagat && normal(p.nom).includes(q)))
    : alfa(M.productes.filter(p => p.categoria === S.tab));
  // les unitats de la reserva que s'està cobrant ja són a la cistella: no es compten dues vegades
  const enCurs = {};
  const rc = S.reserva && M.reserves.find(r => r.ref === S.reserva);
  if (rc) rc.linies.forEach(l => { enCurs[l.producte] = (enCurs[l.producte] || 0) + l.quantitat; });
  let h = q && !llista.length ? `<p class="muted" style="margin:4px 0 12px">Cap producte amb «${esc(S.cerca.trim())}».</p>` : '';
  h += '<div class="grid">' + llista.map(p => {
    const ci = M.categories.indexOf(p.categoria) % 4;
    const dins = suma(Object.keys(S.cistella).filter(k => prodDe(k) === p.id).map(k => S.cistella[k]));
    const res = Math.max(0, p.reservat - (enCurs[p.id] || 0)), q = p.queda - dins - res;
    // preu lliure sense quantitat inicial: no es porta el compte de les que queden
    const estoc = p.lliure && !p.inicial
      ? `<span class="s num">${p.venuts ? `${p.venuts} venut${p.venuts > 1 ? 's' : ''}` : '&nbsp;'}</span>`
      : `<span class="s num ${q <= 1 ? 'low' : ''}">${q < 0 ? `Estoc ${q}` : `Queden ${q}`}${res ? ` · ${res} reservat${res > 1 ? 's' : ''}` : ''}${p.alFora ? ` · ${p.alFora} ${esc(M.fora || 'fora')}` : ''}</span>`;
    return `<button class="tile ${dins ? 'on' : ''}" onclick="afegeix('${p.id}')">${dins ? `<span class="badge num">${dins}</span>` : ''}
      <span class="rj" style="background:var(--cat-${ci})">${iconaCategoria(p.categoria)}</span>
      <span class="n">${esc(p.nom)}</span>${q && M.visibles.length > 1 ? `<span class="s">${esc(p.categoria)}</span>` : ''}<span class="p num">${p.lliure ? 'Preu lliure' : eur(p.preu)}</span>
      ${estoc}</button>`;
  }).join('');
  const esLlibre = !q && /llibre/i.test(S.tab);
  h += `<button class="tile add" onclick="nouProducte()">+ ${esLlibre ? 'Llibre' : 'Afegir'}<span class="muted">no és a la llista</span></button></div>`;
  return h;
}
function afegeix(id) {
  const p = model().productes.find(x => x.id === id);
  if (p && p.lliure) return preuLliure(id);
  S.cistella[id] = (S.cistella[id] || 0) + 1; render();
}
// Producte de preu lliure: es demana el preu cada vegada
function preuLliure(id) {
  const p = model().productes.find(x => x.id === id);
  sheet(`<h2>${esc(p.nom)}</h2><p class="muted" style="margin-bottom:12px">Té preu lliure: posa el que val.</p>
    <form onsubmit="event.preventDefault();desaPreuLliure('${id}')">
      <label class="micro" for="pl">Preu</label><input type="text" id="pl" inputmode="decimal" placeholder="p. ex. 12,00" autocomplete="off">
      <div class="err" id="plerr"></div>
      <div class="row"><button type="button" class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri">Afegir a la cistella</button></div>
    </form>`);
  $('#pl').focus();
}
function desaPreuLliure(id) {
  const c = parseEur($('#pl').value);
  if (!(c > 0)) { $('#plerr').textContent = 'Posa el preu, p. ex. 12 o 12,50'; return; }
  if (c > 100000) { $('#plerr').textContent = 'Aquest preu és massa alt'; return; }
  const k = id + '@' + c;
  S.cistella[k] = (S.cistella[k] || 0) + 1;
  tanca(); render();
}
function canviaQ(id, d) {
  S.cistella[id] = (S.cistella[id] || 0) + d;
  if (S.cistella[id] <= 0) delete S.cistella[id];
  if (!Object.keys(S.cistella).length) { S.cistellaOberta = false; S.reserva = null; }
  render();
}
function totalCistella(M) { return suma(Object.entries(S.cistella).map(([k, q]) => { const p = M.productes.find(x => x.id === prodDe(k)); return p ? preuDe(k, p) * q : 0; })); }
function pintaCistella(M) {
  const el = $('#cartbar');
  if (M) Object.keys(S.cistella).forEach(k => { if (!M.productes.some(p => p.id === prodDe(k))) delete S.cistella[k]; });
  const ids = Object.keys(S.cistella);
  if (!ids.length) S.reserva = null;
  if (!M || S.vista !== 'venda' || !ids.length) { el.innerHTML = ''; return; }
  const n = suma(ids.map(k => S.cistella[k]));
  const rc = S.reserva && M.reserves.find(r => r.ref === S.reserva);
  el.innerHTML = `<div class="wrap"><div class="hero cart">
    ${S.cistellaOberta ? `<div class="lines">${ids.map(k => { const p = M.productes.find(x => x.id === prodDe(k)); return `<div class="line"><span class="nm">${esc(p.nom)}<br><span class="muted num">${eur(preuDe(k, p))} c/u</span></span><div class="step"><button onclick="canviaQ('${k}',-1)">−</button><span class="num">${S.cistella[k]}</span><button onclick="canviaQ('${k}',1)">+</button></div></div>`; }).join('')}
      <button class="clear" onclick="S.cistella={};S.cistellaOberta=false;S.reserva=null;render()">Buidar cistella</button></div>` : ''}
    <div class="foot"><div class="sum" onclick="S.cistellaOberta=!S.cistellaOberta;render()"><div class="micro">${rc ? `Reserva ${rc.num} · ${esc(rc.nom)} · ` : ''}${n} article${n > 1 ? 's' : ''} · ${S.cistellaOberta ? 'amagar' : 'veure'}</div><div class="big num">${eur(totalCistella(M))}</div></div>
    <button class="btn go" onclick="obreCobrar()">Cobrar</button></div></div></div>`;
}

// ---------- COBRAR ----------
let pag = {};
function obreCobrar() {
  const M = model(), rc = S.reserva && M.reserves.find(r => r.ref === S.reserva);
  pag = { sel: null, rebut: null, qui: rc ? rc.nom : '', diners: [] };
  pintaCobrar();
}
// Bitllets i monedes que es poden tocar en cobrar: cada toc suma el que ha donat el client
const PAGA_BITLLETS = [5000, 2000, 1000, 500], PAGA_MONEDES = [200, 100, 50, 20, 10];
function triaPaga(sel, rebut) { pag.sel = sel; pag.rebut = rebut; pag.diners = []; pintaCobrar(); }
function sumaDiner(c) {
  if (pag.sel !== 'Diners') pag.diners = [];
  pag.sel = 'Diners'; pag.diners.push(c); pag.rebut = suma(pag.diners);
  pintaCobrar();
}
function desfesDiner() {
  pag.diners.pop();
  if (pag.diners.length) pag.rebut = suma(pag.diners); else { pag.sel = null; pag.rebut = null; }
  pintaCobrar();
}
function pintaCobrar() {
  const M = model(), t = totalCistella(M), pen = pag.sel === 'Pendent', dn = pag.sel === 'Diners';
  const quants = {};
  if (dn) pag.diners.forEach(c => { quants[c] = (quants[c] || 0) + 1; });
  const boto = c => `<button class="num ${quants[c] ? 'on' : ''}" onclick="sumaDiner(${c})">${etiqueta(c)}${quants[c] ? `<i>×${quants[c]}</i>` : ''}</button>`;
  const abans = $('#overlay .pane'), scroll = abans ? abans.scrollTop : 0; // en un mòbil petit, que no salti amunt a cada toc
  sheet(`<div class="hero" style="margin-bottom:16px"><div class="micro">Total a cobrar</div><div class="big num">${eur(t)}</div></div>
    <div class="micro">Ha pagat amb</div>
    <div class="bills b2"><button class="${pag.sel === 'Exacte' ? 'on' : ''}" onclick="triaPaga('Exacte',${t})">Exacte</button>
      <button class="${pag.sel === 'Altre' ? 'on' : ''}" onclick="triaPaga('Altre',null)">Altre import</button></div>
    <div class="bills b4">${PAGA_BITLLETS.map(boto).join('')}</div>
    <div class="bills b5">${PAGA_MONEDES.map(boto).join('')}</div>
    <div class="donat">${dn ? `<span class="num">${[...PAGA_BITLLETS, ...PAGA_MONEDES].filter(c => quants[c]).map(c => quants[c] > 1 ? `${etiqueta(c)} × ${quants[c]}` : etiqueta(c)).join(' + ')}</span><button class="txtbtn" onclick="desfesDiner()">Desfer</button>` : ''}</div>
    <div class="bills"><button class="tot ${pen ? 'on' : ''}" onclick="triaPaga('Pendent',null)">Ara no paga · pagament pendent</button></div>
    ${pag.sel === 'Altre' ? `<input type="text" inputmode="decimal" id="cust" placeholder="Import rebut, p. ex. 12,50" oninput="pag.rebut=parseEur(this.value);actualitzaCanvi()">` : ''}
    ${pen ? `<label class="micro" for="pq">Qui ho ha de pagar?</label><input type="text" id="pq" maxlength="60" autocomplete="off" placeholder="Nom" value="${esc(pag.qui)}" oninput="pag.qui=this.value;actualitzaCanvi()">
      <p class="muted" style="margin:-4px 0 10px;font-size:14px">S'endu el producte i els diners no entren a la caixa fins que no pagui. Quan pagui, ho marques a Resum › Pendents de pagar.</p>` : ''}
    <div id="chg"></div>
    <div class="row"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" id="okbtn" onclick="confirmaVenda()">${pen ? 'Confirmar sense cobrar' : 'Confirmar venda'}</button></div>`);
  actualitzaCanvi();
  if (abans) $('#overlay .pane').scrollTop = scroll;
  if (pag.sel === 'Altre') $('#cust').focus();
  if (pen && !pag.qui) $('#pq').focus();
}
function actualitzaCanvi() {
  const t = totalCistella(model()), g = pag.rebut;
  let h;
  if (pag.sel === 'Pendent') {
    $('#chg').innerHTML = `<div class="change bad"><div class="micro">Queda pendent de pagar</div><b class="num">${eur(t)}</b></div>`;
    $('#okbtn').disabled = pag.qui.trim().length < 2;
    return;
  }
  const donat = pag.sel === 'Diners' ? `<div class="muted num" style="float:right">Ha donat ${eur(g)}</div>` : '';
  if (g == null) h = `<div class="change"><span class="muted">Toca els bitllets i les monedes que et dona per veure el canvi</span></div>`;
  else if (g < t) h = `<div class="change bad">${donat}<div class="micro">Falten</div><b class="num">${eur(t - g)}</b></div>`;
  else h = `<div class="change good">${donat}<div class="micro">${g === t ? 'Import just' : 'Has de tornar'}</div><b class="num">${eur(g - t)}</b></div>`;
  $('#chg').innerHTML = h;
  $('#okbtn').disabled = g == null || g < t;
}
function confirmaVenda() {
  const M = model();
  const linies = Object.entries(S.cistella).map(([k, q]) => { const p = M.productes.find(x => x.id === prodDe(k)); return { producte: p.id, nom: p.nom, quantitat: q, preu: preuDe(k, p) }; });
  if (!linies.length) return tanca();
  const ref = S.reserva, pendent = pag.sel === 'Pendent' ? pag.qui.trim() : '';
  if (pag.sel === 'Pendent' && pendent.length < 2) return;
  S.cistella = {}; S.cistellaOberta = false; S.reserva = null;
  tanca();
  afegeixOp(Object.assign({ tipus: 'venda', linies, import: suma(linies.map(l => l.quantitat * l.preu)) }, ref ? { ref } : {}, pendent ? { pendent } : {}));
  toast(S.xarxa === 'error' ? 'Venda guardada al mòbil. S\'enviarà quan hi hagi connexió.'
    : pendent ? `Venda guardada: ${pendent} ho ha de pagar` : ref ? 'Reserva recollida i cobrada' : 'Venda guardada');
}

// ---------- PRODUCTE QUE NO ÉS A LA LLISTA ----------
function nouProducte() {
  const esLlibre = /llibre/i.test(S.tab);
  sheet(`<h2>${esLlibre ? 'Llibre' : 'Producte'} que no és a la llista</h2>
    <label class="micro" for="bt">${esLlibre ? 'Títol' : 'Nom'}</label><input type="text" id="bt">
    <label class="micro" for="bp">Preu de venda</label><input type="text" id="bp" inputmode="decimal" placeholder="p. ex. 18,95">
    <div class="row"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" onclick="desaProducte()">Afegir a la cistella</button></div>`);
  $('#bt').focus();
}
function desaProducte() {
  const nom = $('#bt').value.trim(), preu = parseEur($('#bp').value);
  if (!nom || !preu) { toast('Falta el nom o el preu'); return; }
  const M = model();
  const germa = M.productes.find(p => p.categoria === S.tab);
  const id = 'L' + nouId();
  tanca();
  afegeixOp({ tipus: 'producte', producte: { id, nom, categoria: S.tab, proveidor: germa ? germa.proveidor : '', preu, inicial: 1 } });
  S.cistella[id] = 1;
  render();
}

// ---------- CANVI INICIAL I RECOMPTE ----------
// Comptar els diners moneda a moneda (o posar només el total). Es fa en obrir (canvi inicial) i en tancar (recompte).
const BITLLETS = [10000, 5000, 2000, 1000, 500], MONEDES = [200, 100, 50, 20, 10, 5, 2, 1];
const etiqueta = c => c >= 100 ? `${c / 100} €` : `${c} ct`;
// «20 € × 2; 50 ct × 4» ↔ {2000: 2, 50: 4}
const textDetall = o => [...BITLLETS, ...MONEDES].filter(c => o[c] > 0).map(c => `${etiqueta(c)} × ${o[c]}`).join('; ');
function llegeixDetall(t) {
  const o = {};
  String(t || '').split(';').forEach(x => {
    const m = x.match(/(\d+)\s*(€|ct)\s*×\s*(\d+)/);
    if (m) o[m[2] === '€' ? Number(m[1]) * 100 : Number(m[1])] = Number(m[3]);
  });
  return o;
}
let caixa = {};
// tipus: 'canvi' o 'recompte'; valors: {cèntims: quantitat}; total: import si només hi ha el total
function caixaSheet(tipus, valors, total, nomesTotal) {
  caixa = { tipus, nomesTotal: nomesTotal != null ? nomesTotal : !Object.keys(valors).length && total != null };
  const M = model(), canvi = tipus === 'canvi', has = canvi && M && M.canvi != null;
  const fila = c => `<div class="moneda"><label for="d${c}">${etiqueta(c)}</label><input type="text" id="d${c}" inputmode="numeric" autocomplete="off" placeholder="0" value="${valors[c] || ''}" oninput="sumaCaixa()"><span class="num" id="s${c}"></span></div>`;
  sheet(`<h2>${canvi ? 'Amb quant canvi comences?' : 'Comptar la caixa'}</h2>
    <p class="muted" style="margin-bottom:12px">${canvi ? 'Compta els diners que hi ha a la caixa abans de la primera venda.' : 'Compta tots els diners que hi ha a la caixa. L\'app et dirà si quadra.'} Posa quants n'hi ha de cada.</p>
    <div id="cxd" ${caixa.nomesTotal ? 'hidden' : ''}>
      <div class="label">Bitllets</div><div class="panel monedes">${BITLLETS.map(fila).join('')}</div>
      <div class="label">Monedes</div><div class="panel monedes">${MONEDES.map(fila).join('')}</div>
    </div>
    <div id="cxt" ${caixa.nomesTotal ? '' : 'hidden'}><label class="micro" for="ct">Import total</label><input type="text" id="ct" inputmode="decimal" placeholder="p. ex. 50,00" value="${total != null ? euroText(total) : ''}" oninput="sumaCaixa()"></div>
    <button class="txtbtn" style="margin:2px 0 10px" onclick="modeCaixa()">${caixa.nomesTotal ? 'Comptar moneda a moneda' : 'Posar només l\'import total'}</button>
    <div class="peu"><div class="change good" id="cxr"></div>
    <div class="row"><button class="btn sec" onclick="tanca()">${canvi && !has ? 'Més tard' : 'Enrere'}</button><button class="btn pri" onclick="desaCaixa()">${canvi && !has ? 'Començar a vendre' : 'Desar'}</button></div></div>`);
  sumaCaixa();
}
function modeCaixa() {
  const v = llegeixCaixa();
  if (caixa.nomesTotal) caixaSheet(caixa.tipus, {}, null, false);
  else caixaSheet(caixa.tipus, {}, v.error ? null : v.total || null, true);
}
function llegeixCaixa() {
  if (caixa.nomesTotal) { const t = parseEur($('#ct').value); return { total: t, detall: '', error: t == null || t < 0 }; }
  const o = {}; let total = 0, error = false;
  [...BITLLETS, ...MONEDES].forEach(c => {
    const t = ($('#d' + c).value || '').trim(), n = t === '' ? 0 : Number(t);
    if (!Number.isInteger(n) || n < 0) error = true;
    else { o[c] = n; total += n * c; }
  });
  return { total, detall: textDetall(o), error, o };
}
function sumaCaixa() {
  const v = llegeixCaixa();
  if (!caixa.nomesTotal) [...BITLLETS, ...MONEDES].forEach(c => { const n = v.o[c] || 0; $('#s' + c).textContent = n ? eur(n * c) : ''; });
  const M = model();
  let h = `<div class="micro">${v.error ? 'Hi ha alguna quantitat que no és un número' : 'Total'}</div><b class="num">${eur(v.total || 0)}</b>`;
  if (caixa.tipus === 'recompte' && M && !v.error) {
    const esperat = M.esperat, dif = (v.total || 0) - esperat;
    h += `<div class="muted num" style="margin-top:4px">Hi hauria d'haver ${eur(esperat)} · ${dif === 0 ? 'quadra' : `diferència ${dif > 0 ? '+' : ''}${eur(dif)}`}</div>`;
  }
  $('#cxr').innerHTML = h;
}
function desaCaixa() {
  const v = llegeixCaixa();
  if (v.error || v.total == null) { toast(caixa.nomesTotal ? 'Import no vàlid' : 'Revisa les quantitats'); return; }
  tanca();
  afegeixOp({ tipus: caixa.tipus, import: v.total, detall: v.detall });
  if (caixa.tipus === 'canvi') toast(`Canvi inicial: ${eur(v.total)}`);
}
function canviSheet() {
  const M = model(), d = M ? llegeixDetall(M.canviDetall) : {};
  caixaSheet('canvi', d, M && M.canvi != null && !Object.keys(d).length ? M.canvi : null);
}
function recompteSheet() { caixaSheet('recompte', {}, null); }

// ---------- TOTALS ----------
function vTotals(M) {
  const ok = M.vendes.filter(v => !v.anulada);
  let h = `<div class="hero"><div class="micro">Vendes a la parada</div><div class="big num">${eur(M.totalVendes)}</div>
    <div class="sub"><div><span class="micro">Vendes</span><b class="num">${ok.length}</b></div><div><span class="micro">Articles</span><b class="num">${suma(ok.map(v => suma(v.linies.map(l => l.quantitat))))}</b></div><div><span class="micro">Anul·lades</span><b class="num">${M.vendes.length - ok.length}</b></div></div></div>
    <div class="label">Últimes vendes</div>`;
  if (!M.vendes.length) return h + `<p class="muted">Encara no hi ha cap venda.</p>`;
  h += `<div class="panel">${[...M.vendes].reverse().map((v, i) => `<div class="r sale ${v.anulada ? 'void' : ''}"><div class="t">
      <div class="muted num">#${M.vendes.length - i} · ${hhmm(v.ts)}${v.ref ? ` · reserva ${esc(v.ref.slice(1))}` : ''}${v.anulada ? ' · anul·lada' : ''}</div>
      ${v.pendent && !v.anulada ? `<div class="${v.cobrada ? 'muted' : 'pend'}">${v.cobrada ? `Pagada més tard per ${esc(v.pendent)} (${esc(dataCurta(v.cobrada.ts))} ${hhmm(v.cobrada.ts)})` : `Pendent de pagar: ${esc(v.pendent)}`}</div>` : ''}
      ${v.linies.map(l => `<div>${l.quantitat}× ${esc(l.nom)}</div>`).join('')}</div>
      <div style="text-align:right"><div class="v num">${eur(v.total)}</div>${v.anulada ? '' : `<button class="txtbtn" onclick="anulla('${v.op}')">Anul·lar</button>`}</div></div>`).join('')}</div>`;
  return h;
}
function anulla(op) {
  const v = model().vendes.find(x => x.op === op);
  if (!v || !confirm(`Anul·lar aquesta venda de ${eur(v.total)}? Les unitats tornaran a l'estoc.`)) return;
  afegeixOp({ tipus: 'anulacio', ref: op, import: v.total });
  toast('Venda anul·lada');
}

// ---------- PENDENTS DE PAGAR ----------
// Vendes en què la persona s'ha endut el producte sense pagar: quan paga, es marca i els diners entren a la caixa.
function vPendents(M) {
  const totes = M.vendes.filter(v => v.pendent && !v.anulada);
  if (!totes.length) return '';
  const pagades = totes.filter(v => v.cobrada);
  return `<div class="label">Pendents de pagar</div><div class="panel">
    ${M.perCobrar.map(v => `<div class="r sale"><div class="t"><b>${esc(v.pendent)}</b>
        <div class="muted num">${esc(dataCurta(v.ts))} ${hhmm(v.ts)}${v.ref ? ` · reserva ${esc(v.ref.slice(1))}` : ''}</div>
        ${v.linies.map(l => `<div>${l.quantitat}× ${esc(l.nom)}</div>`).join('')}</div>
      <div style="text-align:right"><div class="v num">${eur(v.total)}</div><button class="txtbtn" onclick="haPagat('${v.op}')">Ha pagat</button></div></div>`).join('')}
    ${M.perCobrar.length ? '' : '<div class="r"><span class="muted">Ja ho han pagat tot.</span></div>'}
    ${pagades.length ? `<div class="r"><span class="muted">Pagades més tard: ${pagades.length} · ${eur(suma(pagades.map(v => v.total)))}</span></div>` : ''}</div>`;
}
function haPagat(op) {
  const v = model().perCobrar.find(x => x.op === op);
  if (!v || !confirm(`${v.pendent} paga ara ${eur(v.total)}? Els diners entren a la caixa.`)) return;
  afegeixOp({ tipus: 'cobrament', ref: op, import: v.total, detall: v.pendent });
  toast(`Cobrat: ${eur(v.total)}`);
}

// ---------- VENDA FORA DE LA PARADA ----------
function vFora(M) {
  const nom = esc(M.fora), nOut = suma(Object.values(M.sortides));
  let chip, cos;
  if (!M.retornat) {
    chip = nOut ? '<span class="chip amber">A fora</span>' : '<span class="chip grey">Res a fora</span>';
    cos = alfa(M.productes.filter(p => M.sortides[p.id])).map(p => `<div class="r"><span>${esc(p.nom)}</span><span class="v num">${M.sortides[p.id]}</span></div>`).join('')
      + `<div class="btns"><button class="btn sec" onclick="sortida()">S'endu productes</button><button class="btn pri" onclick="retorn()" ${nOut ? '' : 'disabled'}>Registrar retorn</button></div>`;
  } else {
    const ret = suma(Object.values(M.retorns)), pen = M.foraDeu - M.totalDiners;
    chip = pen > 0 ? '<span class="chip amber">Pendent de cobrar</span>' : '<span class="chip green">Liquidat</span>';
    cos = `<div class="r"><span>Endutes / retornades</span><span class="v num">${nOut} / ${ret}</span></div>
      <div class="r"><span>Venudes</span><span class="v num">${nOut - ret}</span></div>
      <div class="r"><span>Ha de portar</span><span class="v num">${eur(M.foraDeu)}</span></div>
      ${M.diners.map(m => `<div class="r"><span class="muted num">Rebut ${esc(dataCurta(m.ts))} ${hhmm(m.ts)}</span><span class="v num">${eur(m.import)}</span></div>`).join('')}
      <div class="r tot"><span>Pendent</span><span class="v num" style="color:${pen > 0 ? 'var(--amber)' : 'var(--good)'}">${eur(pen)}</span></div>
      ${pen > 0 ? '<div class="btns"><button class="btn pri" onclick="diners()">Anotar diners rebuts</button></div>' : ''}`;
  }
  return `<div class="label">${nom} · venda fora de la parada</div><div class="panel"><div class="r"><b>${nom}</b>${chip}</div>${cos}</div>`;
}
let tmp = {};
// Què s'endu el que ven fora: amb cercador, perquè la llista és llarga. Els triats surten sempre a dalt.
let cercaSortida = '';
function sortida() { tmp = {}; cercaSortida = ''; pintaSortida(); }
function pintaSortida() {
  const M = model();
  sheet(`<h2>${esc(M.fora)} s'endu…</h2>
    <div class="cerca"><input type="search" id="sq" placeholder="Cerca un producte" autocomplete="off" oninput="cercaSortida=this.value;pintaLlistaSortida()"></div>
    <div id="sl"></div>
    <div class="row" style="margin-top:14px"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" id="sok" onclick="desaSortida()">Confirmar sortida</button></div>`);
  pintaLlistaSortida();
}
function canviaSortida(id, d) { tmp[id] = Math.max(0, (tmp[id] || 0) + d); pintaLlistaSortida(); }
function pintaLlistaSortida() {
  const M = model(), el = $('#sl');
  if (!M || !el) return;
  const q = normal(cercaSortida.trim());
  const tots = alfa(M.productes.filter(p => !M.amagades.includes(p.categoria) && !p.lliure));
  const triats = tots.filter(p => tmp[p.id] > 0);
  const resta = tots.filter(p => !(tmp[p.id] > 0) && (!q || normal(p.nom).includes(q)));
  const linia = p => `<div class="line"><span class="nm">${esc(p.nom)}<br><span class="muted num">A la parada: ${p.queda}</span></span>
      <div class="step"><button onclick="canviaSortida('${p.id}',-1)">−</button><span class="num">${tmp[p.id] || 0}</span><button onclick="canviaSortida('${p.id}',1)">+</button></div></div>`;
  const n = suma(triats.map(p => tmp[p.id]));
  el.innerHTML = (triats.length ? `<div class="label">S'endu ${n} unitat${n === 1 ? '' : 's'}</div><div class="panel">${triats.map(linia).join('')}</div>` : '')
    + (resta.length ? `${triats.length ? '<div class="label">Afegir-ne més</div>' : ''}<div class="panel">${resta.map(linia).join('')}</div>`
      : q ? `<p class="muted" style="margin:4px 0">Cap producte amb «${esc(cercaSortida.trim())}».</p>` : '');
}
function desaSortida() {
  const M = model();
  const linies = Object.entries(tmp).filter(([, q]) => q > 0).map(([id, q]) => { const p = M.productes.find(x => x.id === id); return { producte: id, nom: p.nom, quantitat: q, preu: p.preu }; });
  tanca();
  if (!linies.length) return;
  afegeixOp({ tipus: 'sortida', linies });
  toast('Sortida anotada');
}
function retorn() { tmp = {}; pintaRetorn(); }
function pintaRetorn() {
  const M = model();
  const ps = alfa(M.productes.filter(p => M.sortides[p.id]));
  const deu = suma(ps.map(p => (M.sortides[p.id] - (tmp[p.id] || 0)) * p.preu));
  sheet(`<h2>${esc(M.fora)} torna…</h2><p class="muted" style="margin-bottom:10px">Compta el que torna i posa-ho aquí.</p><div class="panel">
    ${ps.map(p => { const q = M.sortides[p.id]; return `<div class="line"><span class="nm">${esc(p.nom)}<br><span class="muted num">Se'n va endur ${q} · venudes ${q - (tmp[p.id] || 0)}</span></span>
      <div class="step"><button onclick="tmp['${p.id}']=Math.max(0,(tmp['${p.id}']||0)-1);pintaRetorn()">−</button><span class="num">${tmp[p.id] || 0}</span><button onclick="tmp['${p.id}']=Math.min(${q},(tmp['${p.id}']||0)+1);pintaRetorn()">+</button></div></div>`; }).join('')}</div>
    <div class="change good" style="margin-top:14px"><div class="micro">Ha de portar</div><b class="num">${eur(deu)}</b></div>
    <div class="row"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" onclick="desaRetorn()">Confirmar retorn</button></div>`);
}
function desaRetorn() {
  const M = model();
  const linies = alfa(M.productes.filter(p => M.sortides[p.id])).map(p => ({ producte: p.id, nom: p.nom, quantitat: tmp[p.id] || 0, preu: p.preu }));
  tanca();
  afegeixOp({ tipus: 'retorn', linies });
  toast('Retorn anotat');
}
function diners() {
  const M = model(), pen = M.foraDeu - M.totalDiners;
  sheet(`<h2>Diners ${esc(de(M.fora))}</h2><p class="muted" style="margin-bottom:12px">Pendent: ${eur(pen)}. Si només en porta una part, posa el que porta.</p>
    <label class="micro" for="dr">Import rebut</label><input type="text" id="dr" inputmode="decimal" value="${euroText(pen)}">
    <div class="row"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" onclick="desaDiners()">Anotar</button></div>`);
}
function desaDiners() {
  const a = parseEur($('#dr').value);
  if (!a) { toast('Import no vàlid'); return; }
  tanca();
  afegeixOp({ tipus: 'diners', import: a });
  toast('Diners anotats a la caixa');
}

// ---------- RESUM ----------
function vResum(M) {
  const admin = M.d.admin, esperat = M.esperat;
  const pend = M.retornat ? M.foraDeu - M.totalDiners : 0;
  let h = `<div class="hero"><div class="micro">Hi hauria d'haver a la caixa</div><div class="big num">${eur(esperat)}</div>
    <div class="sub"><div><span class="micro">Canvi inicial</span><b class="num">${M.canvi == null ? '—' : eur(M.canvi)}</b><button class="herolink" onclick="canviSheet()">${M.canvi == null ? 'Posar' : 'Canviar'}</button></div>
    <div><span class="micro">Vendes</span><b class="num">${eur(M.totalVendes)}</b></div>
    ${M.totalPendent ? `<div><span class="micro">Sense pagar</span><b class="num">− ${eur(M.totalPendent)}</b></div>` : ''}
    ${M.fora ? `<div><span class="micro">${esc(de(M.fora))}</span><b class="num">${eur(M.totalDiners)}</b></div>` : ''}</div></div>`;
  if (M.canvi == null) h += `<div class="notice">Falta posar el canvi inicial de la caixa</div>`;
  if (M.perCobrar.length) h += `<div class="notice">${M.perCobrar.length === 1 ? 'Hi ha 1 venda pendent' : `Hi ha ${M.perCobrar.length} vendes pendents`} de pagar: <span class="num">${eur(M.totalPendent)}</span></div>`;
  if (pend > 0) h += `<div class="notice">${esc(M.fora)} encara ha de portar <span class="num">${eur(pend)}</span></div>`;
  if (M.foraUnitats) h += `<div class="notice">${esc(M.fora)} encara té ${M.foraUnitats} productes a fora</div>`;
  if (M.resPendents.length) h += `<div class="notice">${M.resPendents.length === 1 ? 'Hi ha 1 reserva' : `Hi ha ${M.resPendents.length} reserves`} per recollir</div>`;

  h += `<div class="label">Comptar la caixa</div><div class="panel">`;
  if (M.canviDetall) h += `<div class="r"><span>Canvi inicial<br><span class="muted num" style="font-size:13px">${esc(M.canviDetall)}</span></span><span class="v num">${eur(M.canvi)}</span></div>`;
  if (M.recompte != null) {
    const dif = M.recompte - esperat;
    h += `<div class="r"><span>Comptat${M.recompteDetall ? `<br><span class="muted num" style="font-size:13px">${esc(M.recompteDetall)}</span>` : ''}</span><span class="v num">${eur(M.recompte)}</span></div>
      <div class="r tot"><span>Diferència</span><span class="v num" style="color:${dif === 0 ? 'var(--good)' : 'var(--amber)'}">${dif > 0 ? '+' : ''}${eur(dif)}</span></div>`;
  }
  h += `<div class="btns"><button class="btn sec" onclick="recompteSheet()">${M.recompte != null ? 'Tornar a comptar' : 'Comptar ara'}</button></div></div>`;

  h += vPendents(M);
  if (M.fora) h += vFora(M);

  // Benefici i liquidacions: l'administració sempre; els altres, quan ja s'ha comptat la caixa (llavors el servidor envia els costos)
  if (admin || M.d.costos) {
    const ingres = suma(M.productes.map(p => p.ingres));
    const ambCost = M.productes.filter(p => p.venuts && p.cost != null);
    const falten = M.productes.filter(p => p.venuts && p.cost == null).length;
    const cost = suma(ambCost.map(p => p.venuts * p.cost));
    h += `<div class="label">Benefici per a l'AFA</div>
      <div class="panel"><div class="r"><span>Venut${M.fora ? ` (parada + ${esc(M.fora)})` : ''}</span><span class="v num">${eur(ingres)}</span></div>
      <div class="r"><span>Cost del que s'ha venut</span><span class="v num">− ${eur(cost)}</span></div>
      <div class="r tot"><span>Benefici</span><span class="v num" style="color:var(--good)">${eur(ingres - cost)}</span></div></div>
      ${falten ? `<div class="notice">Falta el preu de cost de ${falten} producte${falten > 1 ? 's' : ''} venut${falten > 1 ? 's' : ''}: el benefici no és definitiu</div>` : ''}
      <div class="label">Liquidacions</div><div class="panel">
      ${liquidacions(M).map(l => `<div class="r"><span>${esc(l.nom)} · a pagar</span><span class="v num">${eur(l.pagar)}${l.faltenCost ? ' *' : ''}</span></div>
        ${l.retorna ? `<div class="r"><span>${esc(l.nom)} · a tornar</span><span class="v num">${l.tornar} unitats</span></div>` : ''}`).join('')}</div>
      ${M.foraUnitats ? `<p class="foot-note">Mentre ${esc(M.fora)} tingui productes a fora, les liquidacions no són definitives.</p>` : ''}`;
  }
  if (admin) {
    h += `<div class="btns"><button class="btn sec" onclick="descarrega()">Descarregar en Excel</button></div>`;
    const obertes = !!M.d.paradeta.reserves, enllac = urlReserves();
    const nRec = M.reserves.filter(r => r.estat === 'recollida').length, nAnul = M.reserves.filter(r => r.estat === 'anullada').length;
    h += `<div class="label">Reserves pel web</div><div class="panel">
      <div class="r"><span>${obertes ? 'La gent pot reservar des del web' : 'El web de reserves està tancat'}</span>${obertes ? '<span class="chip green">Obertes</span>' : '<span class="chip grey">Tancades</span>'}</div>
      <div class="r"><span>Per recollir · recollides · anul·lades</span><span class="v num">${M.resPendents.length} · ${nRec} · ${nAnul}</span></div>
      ${obertes ? `<div class="r"><span class="muted" style="word-break:break-all">${esc(enllac)}</span></div>` : ''}
      <div class="btns"><button class="btn sec" onclick="obreReserves(${!obertes})">${obertes ? 'Tancar-les' : 'Obrir-les'}</button>${obertes ? '<button class="btn sec" onclick="comparteixEnllac()">Compartir l\'enllaç</button>' : ''}</div></div>`;
    h += `<div class="label">Categories</div><div class="panel">
      ${M.categories.map(c => { const n = M.productes.filter(p => p.categoria === c).length; return `<button class="pick r" onclick="categoriaSheet(this.dataset.c)" data-c="${esc(c)}">
        <span><b>${esc(c)}</b><br><span class="muted">${n} producte${n === 1 ? '' : 's'}${alWebApp(M, c) ? '' : ' · no surt al web'}</span></span>${M.amagades.includes(c) ? '<span class="chip grey">Amagada</span>' : '<span class="chip green">A la venda</span>'}</button>`; }).join('')}
      <div class="btns"><button class="btn sec" onclick="novaCategoria()">+ Nova categoria</button></div></div>`;
  }

  M.categories.forEach(c => {
    const ambRes = M.reserves.length > 0;
    h += `<div class="label">${esc(c)}${M.amagades.includes(c) ? ' · amagada' : ''}</div><div class="panel"><table><tr><th>Producte</th><th>Inicial</th><th>Venut</th>${M.fora ? `<th>${esc(M.fora)}</th>` : ''}${ambRes ? '<th>Reserv.</th>' : ''}<th>Queda</th></tr>
      ${alfa(M.productes.filter(p => p.categoria === c)).map(p => { const sense = p.lliure && !p.inicial; // preu lliure sense quantitat: no es compten les que queden
        return `<tr><td>${esc(p.nom)}</td><td>${sense ? '—' : p.inicial}</td><td>${p.venuts}</td>${M.fora ? `<td>${p.alFora || ''}</td>` : ''}${ambRes ? `<td>${p.reservat || ''}</td>` : ''}<td class="${p.queda < 0 && !sense ? 'neg' : ''}">${sense ? '—' : p.queda}</td></tr>`; }).join('')}</table></div>`;
  });

  h += `<div class="label">Sessió</div><div class="panel">
    ${admin ? `<div class="r"><span>Mode administració</span><span class="chip green">Actiu</span></div>` : ''}
    <div class="btns">${admin
      ? (S.admin && S.admin !== S.clau ? '<button class="btn sec" onclick="surtAdmin()">Sortir de l\'administració</button>' : '')
      : '<button class="btn sec" onclick="entraAdmin()">Administració</button>'}
      <button class="btn sec" onclick="surt()">Tancar sessió</button></div></div>
    <p class="foot-note">${DEMO ? 'Mode demo. ' : ''}Aquest mòbil: ${esc(S.dispositiu)}.</p>`;
  return h;
}
function entraAdmin() {
  sheet(`<h2>Administració</h2><p class="muted" style="margin-bottom:12px">Amb la contrasenya d'administració es veuen els costos, el benefici i les liquidacions, i es poden crear paradetes i categories, i obrir les reserves pel web.</p>
    <input type="password" id="ap" placeholder="Contrasenya d'administració"><div class="err" id="aerr"></div>
    <div class="row"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" onclick="provaAdmin()">Entrar</button></div>`);
  $('#ap').focus();
}
async function provaAdmin() {
  const v = $('#ap').value.trim();
  if (!v) return;
  $('#aerr').textContent = 'Comprovant…';
  try {
    const r = await crida({ accio: 'hola', clau: v });
    if (!r.ok && r.error !== 'contrasenya') { $('#aerr').textContent = r.error; return; }
    if (!r.ok || !r.admin) { $('#aerr').textContent = 'No és la contrasenya d\'administració'; return; }
    S.admin = v; LS.set('admin', v);
    tanca(); sincronitza();
  } catch (e) { $('#aerr').textContent = 'Cal connexió per comprovar-la.'; }
}
function surtAdmin() {
  S.admin = null; LS.del('admin');
  if (S.dades) { S.dades.admin = false; S.dades.costos = false; S.dades.productes.forEach(p => delete p.cost); delete S.dades.proveidors; }
  render(); sincronitza();
}

// ---------- RESERVES ----------
let cercaRes = '';
const normal = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function reservesSheet() {
  cercaRes = '';
  sheet(`<h2>Reserves</h2>
    <input type="search" id="rq" placeholder="Busca per nom, número o telèfon" oninput="cercaRes=this.value;pintaLlistaRes()">
    <div id="rl"></div>
    <div class="row" style="margin-top:6px"><button class="btn sec" onclick="tanca()">Tancar</button>${model().resPendents.length ? '<button class="btn sec" onclick="preparaSheet()">Què cal preparar</button>' : ''}</div>`);
  pintaLlistaRes();
}
// Tot el que s'ha reservat i encara no s'ha recollit, sumat per producte: per separar-ho abans d'obrir
function preparaSheet() {
  const M = model(), per = {};
  M.resPendents.forEach(r => r.linies.forEach(l => {
    const x = per[l.producte] || (per[l.producte] = { nom: l.nom, q: 0, reserves: [] });
    x.q += l.quantitat;
    x.reserves.push(r.num);
  }));
  const cat = id => { const p = M.productes.find(x => x.id === id); return p ? p.categoria : 'Altres'; };
  const cats = M.categories.filter(c => Object.keys(per).some(id => cat(id) === c));
  if (Object.keys(per).some(id => !M.categories.includes(cat(id)))) cats.push('Altres');
  const unitats = suma(Object.values(per).map(x => x.q));
  sheet(`<h2>Què cal preparar</h2><p class="muted" style="margin-bottom:12px">${M.resPendents.length} ${M.resPendents.length === 1 ? 'reserva' : 'reserves'} per recollir · ${unitats} unitat${unitats === 1 ? '' : 's'}</p>
    ${cats.map(c => `<div class="label">${esc(c)}</div><div class="panel">${alfa(Object.entries(per).filter(([id]) => cat(id) === c).map(([, x]) => x))
      .map(x => `<div class="r"><span>${esc(x.nom)}<br><span class="muted num">Reserves ${x.reserves.sort((a, b) => a - b).join(', ')}</span></span><span class="v num">${x.q}</span></div>`).join('')}</div>`).join('')}
    <div class="row" style="margin-top:14px"><button class="btn sec" onclick="reservesSheet()">Enrere</button></div>`);
}
function pintaLlistaRes() {
  const M = model(), el = $('#rl');
  if (!M || !el) return;
  const f = normal(cercaRes.trim()), xifres = f.replace(/\D/g, '');
  const ordre = { pendent: 0, recollida: 1, anullada: 2 };
  const llista = M.reserves
    .filter(r => !f || normal(r.nom).includes(f) || String(r.num) === f || (xifres.length >= 3 && r.telefon.replace(/\D/g, '').includes(xifres)))
    .sort((a, b) => ordre[a.estat] - ordre[b.estat] || a.num - b.num);
  const chip = { pendent: '<span class="chip amber">Per recollir</span>', recollida: '<span class="chip green">Recollida</span>', anullada: '<span class="chip grey">Anul·lada</span>' };
  el.innerHTML = llista.length ? llista.map(r => `<div class="panel resv ${r.estat}">
      <div class="r"><span><b>${r.num} · ${esc(r.nom)}</b><br><a class="muted num" href="tel:${esc(r.telefon.replace(/[^\d+]/g, ''))}">${esc(r.telefon)}</a></span>${chip[r.estat]}</div>
      ${r.comentari ? `<div class="comentari">«${esc(r.comentari)}»</div>` : ''}
      ${r.linies.map(l => `<div class="r"><span>${l.quantitat}× ${esc(l.nom)}</span><span class="v num">${eur(l.quantitat * l.preu)}</span></div>`).join('')}
      <div class="r tot"><span>Total</span><span class="v num">${eur(suma(r.linies.map(l => l.quantitat * l.preu)))}</span></div>
      ${r.estat === 'pendent' ? `<div class="btns">${M.d.admin ? `<button class="btn sec danger" data-ref="${esc(r.ref)}" onclick="anullaReserva(this.dataset.ref)">Anul·lar</button>` : ''}<button class="btn pri" data-ref="${esc(r.ref)}" onclick="recull(this.dataset.ref)">Recollir i cobrar</button></div>` : ''}
    </div>`).join('') : `<p class="muted" style="padding:10px 0 16px">${M.reserves.length ? 'Cap reserva no coincideix.' : 'Encara no hi ha cap reserva.'}</p>`;
}
function recull(ref) {
  const M = model(), r = M.reserves.find(x => x.ref === ref);
  if (!r) return;
  if (Object.keys(S.cistella).length && S.reserva !== ref && !confirm('A la cistella hi ha altres productes. Els treus i hi poses la reserva?')) return;
  S.cistella = {};
  r.linies.forEach(l => { if (M.productes.some(p => p.id === l.producte)) S.cistella[l.producte] = (S.cistella[l.producte] || 0) + l.quantitat; });
  S.reserva = ref; S.cistellaOberta = true; S.vista = 'venda';
  tanca(); render(); obreCobrar();
}
function anullaReserva(ref) {
  const r = model().reserves.find(x => x.ref === ref);
  if (!r || !confirm(`Anul·lar la reserva ${r.num} de ${r.nom}? Els productes tornaran a estar a la venda.`)) return;
  afegeixOp({ tipus: 'anulReserva', ref });
  toast('Reserva anul·lada');
  pintaLlistaRes();
}
function urlReserves() { return new URL('reserves.html', location.href).href; }
async function obreReserves(obrir) {
  try {
    const r = await crida({ accio: 'reservesObertes', paradeta: S.paradeta, obertes: obrir });
    if (!r.ok) { toast(r.error); return; }
    toast(obrir ? 'Reserves obertes' : 'Reserves tancades');
    sincronitza();
  } catch (e) { toast('Cal connexió per fer-ho.'); }
}
function comparteixEnllac() {
  const url = urlReserves();
  if (navigator.share) { navigator.share({ title: 'Reserves de la paradeta de l\'AFA', url }).catch(() => {}); return; }
  if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Enllaç copiat'), () => prompt('Copia l\'enllaç:', url));
  else prompt('Copia l\'enllaç:', url);
}

// ---------- CATEGORIES (administració) ----------
async function accioAdmin(p, err, fet) {
  $(err).textContent = 'Desant…';
  try {
    const r = await crida(Object.assign({ paradeta: S.paradeta }, p));
    if (!r.ok) { $(err).textContent = r.error; return null; }
    tanca(); toast(fet); sincronitza();
    return r;
  } catch (e) { $(err).textContent = 'Cal connexió per fer-ho.'; return null; }
}
function categoriaSheet(c) {
  const M = model();
  const ps = alfa(M.productes.filter(p => p.categoria === c)), amagada = M.amagades.includes(c);
  const usada = ps.some(p => M.ambMoviments.has(p.id));
  const web = alWebApp(M, c), reservable = ps.some(p => !p.lliure);
  tmp = { cat: c };
  sheet(`<h2>${esc(c)}</h2><p class="muted" style="margin-bottom:12px">${ps.length} producte${ps.length === 1 ? '' : 's'}: ${ps.slice(0, 6).map(p => esc(p.nom)).join(', ')}${ps.length > 6 ? '…' : ''}</p>
    <div class="panel"><div class="r"><span>${amagada ? 'Ara no surt a la pantalla de venda.' : 'Surt a la pantalla de venda.'}</span></div>
      <div class="btns"><button class="btn sec" onclick="amagaCategoria(${!amagada})">${amagada ? 'Tornar-la a mostrar' : 'Amagar-la'}</button></div></div>
    <div class="panel" style="margin-top:12px"><div class="r"><span>${!reservable ? 'No surt al web de reserves: els seus productes tenen preu lliure.' : web ? 'Surt al web de reserves.' : 'No surt al web de reserves (a la venda hi continua).'}</span></div>
      ${reservable ? `<div class="btns"><button class="btn sec" onclick="webCategoria(${!web})">${web ? 'Treure-la del web' : 'Posar-la al web'}</button></div>` : ''}</div>
    <div class="panel" style="margin-top:12px">${usada
      ? `<div class="r"><span class="muted">No es pot esborrar perquè ja s'hi ha venut o mogut algun producte. Si l'amagues, deixa de sortir a la venda però continua comptant a la caixa, al resum i a l'Excel.</span></div>`
      : `<div class="r"><span>Esborrar la categoria i els seus productes, també del full de Google.</span></div>
        <div class="btns"><button class="btn sec danger" onclick="esborraCategoria()">Esborrar</button></div>`}</div>
    <div class="err" id="cerr"></div>
    <div class="row" style="margin-top:14px"><button class="btn sec" onclick="tanca()">Tancar</button></div>`);
}
function webCategoria(alWeb) {
  accioAdmin({ accio: 'webCategoria', categoria: tmp.cat, alWeb }, '#cerr', alWeb ? 'Ara surt al web de reserves' : 'Ja no surt al web de reserves');
}
function amagaCategoria(amagar) {
  accioAdmin({ accio: 'amagaCategoria', categoria: tmp.cat, amagar }, '#cerr', amagar ? 'Categoria amagada' : 'Categoria a la venda');
}
async function esborraCategoria() {
  if (!confirm(`Esborrar «${tmp.cat}» i tots els seus productes? No es pot desfer.`)) return;
  const r = await accioAdmin({ accio: 'esborraCategoria', categoria: tmp.cat }, '#cerr', 'Categoria esborrada');
  if (!r && $('#cerr') && $('#cerr').textContent === 'te-moviments') $('#cerr').textContent = 'Algú hi ha venut un producte fa poc: ja no es pot esborrar. La pots amagar.';
}
function novaCategoria() {
  const provs = (S.dades && S.dades.proveidors || []).map(p => p.nom).sort((a, b) => a.localeCompare(b, 'ca'));
  sheet(`<h2>Nova categoria</h2>
    <label class="micro" for="cn">Nom de la categoria</label><input type="text" id="cn" placeholder="p. ex. Jocs de taula">
    <label class="micro" for="cp">Proveïdor</label>
    <select id="cp" onchange="$('#cpn').hidden=this.value!=='+'"><option value="">Cap (és de l'AFA)</option>${provs.map(p => `<option>${esc(p)}</option>`).join('')}<option value="+">Un altre…</option></select>
    <div id="cpn" hidden><input type="text" id="cpx" placeholder="Nom del proveïdor">
      <label class="micro" for="cpd">Descompte que us fa (%)</label><input type="text" id="cpd" inputmode="decimal" placeholder="p. ex. 15">
      <label class="chk"><input type="checkbox" id="cpr" checked> El que sobra es torna al proveïdor</label></div>
    <div class="label" style="margin-top:16px">Primer producte</div>
    <label class="micro" for="cpn1">Nom</label><input type="text" id="cpn1">
    <label class="chk"><input type="checkbox" id="cpl" onchange="$('#cppw').hidden=this.checked"> Preu lliure (es posa en el moment de vendre, p. ex. pastissos)</label>
    <div id="cppw"><label class="micro" for="cpp">Preu de venda</label><input type="text" id="cpp" inputmode="decimal" placeholder="p. ex. 24,90"></div>
    <label class="micro" for="cpc">Preu de cost (si el deixes buit, es calcula amb el descompte)</label><input type="text" id="cpc" inputmode="decimal">
    <label class="micro" for="cpq">Quantitat</label><input type="text" id="cpq" inputmode="numeric" placeholder="p. ex. 3">
    <div class="err" id="cerr"></div>
    <div class="row"><button class="btn sec" onclick="tanca()">Enrere</button><button class="btn pri" onclick="creaCategoria()">Crear</button></div>
    <p class="foot-note">La resta de productes els pots afegir al full de Google, o a la venda amb «+ Afegir».</p>`);
  $('#cn').focus();
}
function creaCategoria() {
  const lliure = $('#cpl').checked;
  const categoria = $('#cn').value.trim(), nom = $('#cpn1').value.trim(), preu = lliure ? null : parseEur($('#cpp').value), cost = parseEur($('#cpc').value);
  const sel = $('#cp').value, proveidor = sel === '+' ? $('#cpx').value.trim() : sel;
  const inicial = parseInt($('#cpq').value, 10) || 0;
  if (!categoria) { $('#cerr').textContent = 'Falta el nom de la categoria'; return; }
  if (sel === '+' && !proveidor) { $('#cerr').textContent = 'Falta el nom del proveïdor'; return; }
  if (!nom || (!preu && !lliure)) { $('#cerr').textContent = 'Falta el nom o el preu del primer producte'; return; }
  const descompte = sel === '+' ? $('#cpd').value.trim().replace('%', '') : '';
  accioAdmin({ accio: 'novaCategoria', categoria, proveidor, retorna: sel === '+' && $('#cpr').checked, descompte, producte: { nom, preu, cost, inicial, lliure } }, '#cerr', `Categoria «${categoria}» creada`)
    .then(r => { if (r) { S.tab = categoria; } });
}

// ---------- Excel per guardar (administració) ----------
// Pestanyes: Resum, Liquidacions (per proveïdor i producte), Què cal demanar, Productes, Vendes i Reserves
const B = t => ({ t, b: true }), E = c => (c == null ? null : { e: c }), EB = c => (c == null ? null : { e: c, b: true });
const dataHora = iso => iso ? `${new Date(iso).toLocaleDateString('ca-ES')} ${hhmm(iso)}` : '';
const AFA_GRUP = 'De l\'AFA (sense proveïdor)';

// Quan es va esgotar cada producte i en quin punt de la venda era (0 = a l'inici, 1 = al final).
// Les estones sense vendre de més d'una hora (la nit, per exemple) no compten.
function esgotats(M) {
  const ok = M.vendes.filter(v => !v.anulada), ts = ok.map(v => new Date(v.ts).getTime());
  const pos = []; let acc = 0;
  ts.forEach((t, i) => { if (i) acc += Math.min(Math.max(t - ts[i - 1], 0), 3600e3); pos.push(acc); });
  const o = {}, venut = {};
  ok.forEach((v, i) => v.linies.forEach(l => {
    const p = M.productes.find(x => x.id === l.producte);
    if (!p || !p.inicial || o[p.id]) return;
    venut[p.id] = (venut[p.id] || 0) + l.quantitat;
    if (venut[p.id] >= p.inicial - p.venutsFora - p.alFora) o[p.id] = { ts: v.ts, punt: acc ? pos[i] / acc : 1 };
  }));
  return o;
}

// Massa pocs / Just / Bé / Massa, i quantes en demanaríem la pròxima vegada
function valoracio(p, esg) {
  const demanda = p.venuts + p.reservat;
  if (esg && esg.punt < 0.75) return { v: 'Massa pocs', ordre: 0, proposta: Math.ceil(p.venuts / Math.max(esg.punt, 0.25)) };
  if (esg) return { v: 'Just', ordre: 1, proposta: Math.ceil(demanda * 1.15) };
  if (demanda * 2 >= p.inicial) return { v: 'Bé', ordre: 2, proposta: Math.ceil(demanda * 1.1) };
  return { v: 'Massa', ordre: 3, proposta: demanda ? Math.ceil(demanda * 1.1) : 0 };
}

function grupsLiquidacio(M) {
  const g = {};
  M.productes.forEach(p => {
    const k = p.proveidor || AFA_GRUP;
    (g[k] || (g[k] = { nom: k, afa: !p.proveidor, retorna: p.proveidor ? (M.provs[k] ? M.provs[k].retorna : true) : false, productes: [] })).productes.push(p);
  });
  return Object.values(g).sort((a, b) => (a.afa - b.afa) || a.nom.localeCompare(b.nom, 'ca'));
}

function descarrega() {
  const M = model();
  if (!M) return;
  const ok = M.vendes.filter(v => !v.anulada);
  const benefici = p => p.cost == null ? null : p.ingres - p.venuts * p.cost;
  const grups = grupsLiquidacio(M).map(g => {
    const t = { pagar: 0, tornar: 0, ingres: 0, benefici: 0, faltenCost: 0, inicial: 0, venuts: 0, queda: 0 };
    g.productes.forEach(p => {
      t.inicial += p.inicial; t.venuts += p.venuts; t.queda += p.queda; t.ingres += p.ingres;
      if (p.cost == null) { if (p.venuts) t.faltenCost++; } else { t.pagar += p.venuts * p.cost; t.benefici += benefici(p); }
      if (g.retorna) t.tornar += Math.max(0, p.queda);
    });
    return Object.assign(g, { t });
  });
  const tot = k => suma(grups.map(g => g.t[k]));
  const faltenCost = tot('faltenCost');

  // Resum
  const r = [[{ t: `Paradeta ${S.paradeta}`, h: true }], ['Descarregat el', dataHora(new Date().toISOString())], [],
    [B('Vendes i benefici')],
    ['Venut (el que s\'ha cobrat)', E(tot('ingres'))],
    ['Cost del que s\'ha venut', E(tot('pagar'))],
    [B('Benefici per a l\'AFA'), EB(tot('benefici'))]];
  if (faltenCost) r.push(['Atenció', `Falta el preu de cost de ${faltenCost} producte${faltenCost > 1 ? 's' : ''} venut${faltenCost > 1 ? 's' : ''}: el benefici no és definitiu`]);
  r.push(['Vendes', ok.length], ['Vendes anul·lades', M.vendes.length - ok.length], ['Unitats venudes', tot('venuts')], [],
    [B('Liquidacions'), B('A pagar'), B('Unitats a tornar'), B('Venut'), B('Benefici AFA')]);
  grups.forEach(g => r.push([g.nom, g.afa ? null : E(g.t.pagar), g.retorna ? g.t.tornar : null, E(g.t.ingres), E(g.t.benefici)]));
  r.push([B('Total'), EB(tot('pagar')), { n: tot('tornar'), b: true }, EB(tot('ingres')), EB(tot('benefici'))], [], [B('Caixa')],
    ['Canvi inicial', E(M.canvi), M.canviDetall || ''], ['Vendes a la parada', E(M.totalVendes)]);
  if (M.totalPendent) r.push(['Vendes pendents de pagar', E(-M.totalPendent)]);
  if (M.fora) r.push([`Diners ${de(M.fora)}`, E(M.totalDiners)]);
  r.push([B('Hi hauria d\'haver'), EB(M.esperat)]);
  if (M.recompte != null) r.push(['Comptat', E(M.recompte), M.recompteDetall || ''], ['Diferència', E(M.recompte - M.esperat)]);
  if (M.resPendents.length) r.push([], ['Atenció', `Hi ha ${M.resPendents.length} reserves per recollir: les seves unitats compten com a «queda»`]);

  // Liquidacions, per proveïdor i producte
  const l = [[{ t: 'Liquidacions', h: true }], ['Per a cada proveïdor: què se li paga (venut × cost), què se li torna (el que queda) i què guanya l\'AFA.'], []];
  grups.forEach(g => {
    l.push([B(g.nom + (g.afa ? '' : g.retorna ? ' · accepta devolucions' : ' · no accepta devolucions'))],
      ['Producte', 'Preu venda', 'Cost unitari', 'Inicial', 'Venut', 'A pagar', 'Queda', 'A tornar', 'Import venut', 'Benefici AFA'].map(B));
    alfa(g.productes).forEach(p => l.push([p.nom, p.lliure ? 'Lliure' : E(p.preu), p.cost == null ? 'Falta' : E(p.cost), p.inicial, p.venuts,
      g.afa ? null : (p.cost == null ? (p.venuts ? 'Falta el cost' : E(0)) : E(p.venuts * p.cost)),
      p.queda, g.retorna ? Math.max(0, p.queda) : null, E(p.ingres), benefici(p) == null ? null : E(benefici(p))]));
    l.push([B('Total'), null, null, { n: g.t.inicial, b: true }, { n: g.t.venuts, b: true }, g.afa ? null : EB(g.t.pagar), { n: g.t.queda, b: true },
      g.retorna ? { n: g.t.tornar, b: true } : null, EB(g.t.ingres), EB(g.t.benefici)], []);
  });

  // Què cal demanar
  const esg = esgotats(M);
  const q = [[{ t: 'Què cal demanar la pròxima vegada', h: true }],
    ['Massa pocs: es va esgotar abans de l\'últim quart de la venda. Just: es va esgotar cap al final. Bé: se\'n va vendre més de la meitat. Massa: se\'n va vendre menys de la meitat.'],
    ['La proposta és orientativa: si es va esgotar d\'hora, el que s\'hauria pogut vendre al mateix ritme; si no, el que es va vendre més un petit marge. Les reserves per recollir compten com a venudes.'], [],
    ['Producte', 'Proveïdor', 'Demanat', 'Venut', 'Reservat', '% venut', 'Esgotat', 'Valoració', 'Proposta'].map(B)];
  M.productes.filter(p => p.inicial > 0)
    .map(p => ({ p, e: esg[p.id], val: valoracio(p, esg[p.id]) }))
    .sort((a, b) => a.val.ordre - b.val.ordre || a.p.nom.localeCompare(b.p.nom, 'ca'))
    .forEach(({ p, e, val }) => q.push([p.nom, p.proveidor || 'AFA', p.inicial, p.venuts, p.reservat || null,
      Math.round((p.venuts + p.reservat) * 100 / p.inicial) + ' %', e ? dataHora(e.ts) : '', val.v, val.proposta]));

  // Productes
  const pr = [['Producte', 'Categoria', 'Proveïdor', 'Preu', 'Cost', 'Inicial', 'Venut a la parada', ...(M.fora ? ['Venut fora'] : []), 'Queda', 'Reservat per recollir', 'Import venut', 'Cost del venut'].map(B)];
  alfa(M.productes).forEach(p => pr.push([p.nom, p.categoria, p.proveidor, p.lliure ? 'Lliure' : E(p.preu), E(p.cost), p.inicial, p.venutsParada,
    ...(M.fora ? [p.venutsFora] : []), p.queda, p.reservat || null, E(p.ingres), p.cost == null ? null : E(p.venuts * p.cost)]));

  // Vendes
  const ve = [['Núm.', 'Data', 'Hora', 'Productes', 'Unitats', 'Import', 'Reserva', 'Estat'].map(B)];
  M.vendes.forEach((v, i) => ve.push([i + 1, new Date(v.ts).toLocaleDateString('ca-ES'), hhmm(v.ts), v.linies.map(x => `${x.quantitat}× ${x.nom}`).join(', '),
    suma(v.linies.map(x => x.quantitat)), E(v.total), v.ref ? v.ref.slice(1) : '',
    v.anulada ? 'Anul·lada' : v.pendent ? (v.cobrada ? `Pagada més tard per ${v.pendent} (${dataHora(v.cobrada.ts)})` : `Pendent de pagar: ${v.pendent}`) : '']));
  ve.push([], [B('Total'), null, null, null, { n: suma(ok.map(v => suma(v.linies.map(x => x.quantitat)))), b: true }, EB(M.totalVendes)]);

  const fulls = [
    { nom: 'Resum', amples: [34, 14, 18, 14, 14], files: r },
    { nom: 'Liquidacions', amples: [34, 11, 12, 8, 8, 13, 8, 9, 13, 13], files: l },
    { nom: 'Què cal demanar', amples: [30, 22, 10, 8, 10, 9, 17, 12, 10], files: q },
    { nom: 'Productes', amples: [30, 16, 22, 10, 10, 8, 10, ...(M.fora ? [10] : []), 8, 10, 13, 13], files: pr },
    { nom: 'Vendes', amples: [6, 11, 7, 60, 8, 11, 8, 40], files: ve }
  ];
  if (M.reserves.length) {
    const estat = { pendent: 'Per recollir', recollida: 'Recollida', anullada: 'Anul·lada' };
    const re = [['Núm.', 'Data', 'Nom', 'Telèfon', 'Productes', 'Import', 'Estat', 'Comentari'].map(B)];
    M.reserves.forEach(x => re.push([x.num, dataHora(x.ts), x.nom, x.telefon, x.linies.map(y => `${y.quantitat}× ${y.nom}`).join(', '),
      E(suma(x.linies.map(y => y.quantitat * y.preu))), estat[x.estat], x.comentari || '']));
    fulls.push({ nom: 'Reserves', amples: [6, 16, 22, 13, 50, 11, 12, 30], files: re });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(Excel.llibre(fulls));
  a.download = `Paradeta ${S.paradeta}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------- Engegar ----------
render();
if (S.clau) sincronitza();
setInterval(() => { if (document.visibilityState === 'visible') sincronitza(); }, 30000);
window.addEventListener('online', sincronitza);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sincronitza(); });

// ---------- Versió nova de l'app ----------
// Quan es publica una versió nova, el mòbil se la baixa de fons. Llavors l'app es torna a carregar sola,
// però només quan no molesta: sense res a la cistella, sense cap finestra oberta i sense res per enviar.
if ('serviceWorker' in navigator) {
  const teniaVersio = !!navigator.serviceWorker.controller; // la primera vegada no cal tornar a carregar
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (teniaVersio) S.versioNova = true; });
  const busca = () => navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') busca(); });
  setInterval(busca, 15 * 60000); // si l'app es queda oberta tota la paradeta
  setInterval(() => {
    if (S.versioNova && !Object.keys(S.cistella).length && !$('#overlay').innerHTML && !sincronitzant && !S.cua.length) location.reload();
  }, 2000);
}
