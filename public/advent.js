/* BLACKOUT CHRISTMAS — Calendario dell'Avvento (lato cliente)
 *
 * Il server decide TUTTO: quale casella è di oggi, cosa è bloccato, cosa è scaduto. Qui non si legge
 * mai l'orologio del telefono per decidere (si usa solo per programmare il prossimo aggiornamento).
 * Se qualcosa va storto questo file non deve mai disturbare il menu: ogni errore resta qui dentro.
 */
(function () {
  'use strict';

  const API = '/api/advent';
  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const REDUCED = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false, addEventListener() {} };
  const ICON_LOCK = '<svg class="door__lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  const ICON_DOOR = '<svg class="adv-entry__door" viewBox="0 0 54 72" aria-hidden="true"><defs><radialGradient id="advL" cx="55%" cy="62%" r="70%"><stop offset="0" stop-color="#ffd592"/><stop offset=".45" stop-color="#e8913a"/><stop offset="1" stop-color="#3a1809"/></radialGradient></defs><path d="M4 70V27C4 13 14 3 27 3s23 10 23 24v43z" fill="url(#advL)" stroke="#d8bd86" stroke-opacity=".7"/><path d="M4 70V27C4 17 8 9 15 6v58z" fill="#1c1b22" stroke="#d8bd86" stroke-opacity=".6"/><circle cx="12" cy="40" r="1.6" fill="#d8bd86"/><circle cx="35" cy="56" r="1.6" fill="#fff3d2"/></svg>';

  /* ── utilità ─────────────────────────────────────────────────────────── */
  const $ = id => document.getElementById(id);
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const eur = v => '€' + Number(v).toFixed(2).replace('.', ',');
  const prefersReduced = () => !!REDUCED.matches;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage bloccato: si resta in memoria */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* idem */ } },
  };

  const longDate = ymd => { const [, m, d] = ymd.split('-').map(Number); return (d === 1 ? '1°' : d) + ' ' + MESI[m - 1]; };
  const nextYmd = ymd => { const [y, m, d] = ymd.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + 1)); return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0') + '-' + String(t.getUTCDate()).padStart(2, '0'); };
  const fmtCache = {};
  function fmt(kind, tz) {
    const k = kind + tz;
    if (!fmtCache[k]) {
      fmtCache[k] = kind === 'hm'
        ? new Intl.DateTimeFormat('it-IT', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        : new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    }
    return fmtCache[k];
  }
  const hm = (iso, tz) => fmt('hm', tz).format(new Date(iso));
  const ymdOf = (iso, tz) => fmt('ymd', tz).format(new Date(iso));

  /** "Valida il 1° dicembre fino a mezzanotte." — i limiti reali, senza giri di parole */
  function validityText(v, tz) {
    const from = hm(v.validFrom, tz), until = hm(v.validUntil, tz), untilDay = ymdOf(v.validUntil, tz);
    let s = (v.valid ? 'Valida il ' : 'Era valida il ') + longDate(v.date);
    if (from !== '00:00') s += ' dalle ' + from;
    if (until === '00:00' && untilDay === nextYmd(v.date)) s += ' fino a mezzanotte';
    else if (untilDay === v.date) s += ' fino alle ' + until;
    else if (untilDay === nextYmd(v.date) && Number(until.slice(0, 2)) < 6) s += ' fino alle ' + until + ' di notte';
    else s += ' fino alle ' + until + ' del ' + longDate(untilDay);
    return s + '.';
  }

  /* ── stato ───────────────────────────────────────────────────────────── */
  const live = { cal: null, preview: false, source: null, opened: new Set(), age: false };
  let ctx = live;
  let offset = 0;                         // differenza orologio server − orologio telefono, solo per programmare i timer
  let refreshTimer = null, dialog = null, nodes = null, openedFrom = null, busy = false, onDialogClose = null;
  let entrySnow = null, dialogSnow = null, toastShown = false, opening = null;   // opening = { finish, cancel } mentre una porta si sta aprendo
  const loadedFonts = { done: false };
  let fx = null, fxPromise = null;       // effetti GSAP (opzionali): se non si caricano resta l'animazione di base
  const fxOn = () => !!(fx && !prefersReduced());
  function syncFxClass() { if (dialog) dialog.classList.toggle('adv-fx-on', fxOn()); }
  function loadFx() {
    if (fxPromise || prefersReduced()) return fxPromise;
    const conn = navigator.connection;
    if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return null;   // connessione lenta: niente file in più
    const add = src => new Promise((ok, ko) => { const sc = document.createElement('script'); sc.src = src; sc.async = false; sc.onload = ok; sc.onerror = ko; document.head.appendChild(sc); });
    fxPromise = add('/vendor/gsap.min.js').then(() => add('/advent-fx.js')).then(() => { fx = window.BlackoutAdventFX || null; syncFxClass(); }).catch(() => { fx = null; });
    return fxPromise;
  }

  live.source = { day: n => getJson(API + '/day/' + n).then(d => d.data) };

  function getJson(url, ms = 9000) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctl && setTimeout(() => ctl.abort(), ms);
    return fetch(url, { cache: 'no-store', signal: ctl && ctl.signal })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(j => { if (!j || j.success === false) throw new Error('risposta non valida'); return j; })
      .finally(() => t && clearTimeout(t));
  }

  const openedKey = () => 'bo-adv-opened-' + (live.cal && live.cal.year);
  function loadOpened() {
    try { live.opened = new Set(JSON.parse(store.get(openedKey()) || '[]')); } catch (e) { live.opened = new Set(); }
  }
  function saveOpened() { if (!ctx.preview) store.set(openedKey(), JSON.stringify([...live.opened])); }
  const ageOk = () => ctx.preview ? ctx.age : store.get('bo-adv-age') === ctx.cal.today;
  function setAgeOk() { if (ctx.preview) ctx.age = true; else store.set('bo-adv-age', ctx.cal.today); }

  const doorOf = day => ctx.cal && ctx.cal.doors && ctx.cal.doors.find(d => d.day === day);
  const todayDoor = () => ctx.cal && ctx.cal.doors && ctx.cal.doors.find(d => d.isToday);
  // La sorpresa "di adesso": dopo mezzanotte quella di ieri vale ancora fino alla chiusura del pub, mentre quella di oggi si apre più tardi.
  const currentDoor = () => {
    const doors = (ctx.cal && ctx.cal.doors) || [];
    const active = doors.filter(d => d.state === 'available' || d.state === 'unavailable');
    return active.length ? active[active.length - 1] : doors.find(d => d.isToday);
  };

  function loadFonts() {
    if (loadedFonts.done) return; loadedFonts.done = true;
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@1,600&display=swap';
    document.head.appendChild(l);
  }

  /* ── neve leggera (si ferma quando la pagina non si vede) ────────────── */
  function Snow(canvas, max) {
    const c = canvas.getContext('2d');
    let flakes = [], raf = 0, running = false, w = 0, h = 0;
    function size() {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = canvas.width = Math.max(1, Math.round(r.width * dpr)); h = canvas.height = Math.max(1, Math.round(r.height * dpr));
      const n = Math.min(max, Math.round((r.width * r.height) / 14000));
      flakes = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, r: (0.6 + Math.random() * 1.5) * dpr, v: (0.12 + Math.random() * 0.34) * dpr, d: Math.random() * 6.28, s: 0.15 + Math.random() * 0.45 }));
    }
    function frame() {
      if (!running) return;
      c.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.y += f.v; f.d += 0.012; f.x += Math.sin(f.d) * f.s;
        if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w; }
        c.fillStyle = 'rgba(255,244,222,' + (0.18 + f.r / 7).toFixed(2) + ')';
        c.beginPath(); c.arc(f.x, f.y, f.r, 0, 6.283); c.fill();
      }
      raf = requestAnimationFrame(frame);
    }
    return {
      start() { if (running || prefersReduced() || document.hidden) return; size(); running = true; raf = requestAnimationFrame(frame); },
      stop() { running = false; cancelAnimationFrame(raf); c.clearRect(0, 0, w, h); },
      get running() { return running; },
    };
  }

  /* ── ingresso nel menu ───────────────────────────────────────────────── */
  function brandTitle(text, parent) {
    // "BLACKOUT CHRISTMAS" → la K ribaltata e rossa del logo del pub, il resto in ottone
    const m = /^(BLAC)K(OUT)(.*)$/i.exec(text || '');
    if (!m) { parent.textContent = text; return; }
    parent.append(m[1].toUpperCase());
    const k = el('span', 'k', 'K'); k.setAttribute('aria-hidden', 'true');
    parent.append(k, m[2].toUpperCase() + m[3]);
    parent.setAttribute('aria-label', text);
  }

  function entryCopy() {
    const d = currentDoor(), c = ctx.cal;
    if (d && d.state === 'available') return { line: 'Scopri la sorpresa di oggi.', button: 'Apri la casella di oggi', open: true };
    if (d && d.state === 'locked' && d.unlocksAt) return { line: 'La sorpresa di oggi si apre alle ' + hm(d.unlocksAt, c.timezone) + '.', button: 'Apri il calendario' };
    if (d && d.state === 'expired') return { line: 'La sorpresa di oggi è terminata. Rivedi quelle passate.', button: 'Apri il calendario' };
    if (d && d.state === 'unavailable') return { line: 'La sorpresa di oggi non è disponibile al momento.', button: 'Apri il calendario' };
    return { line: 'Oggi la casella è vuota, ma il calendario ti aspetta.', button: 'Apri il calendario' };
  }

  function renderEntry() {
    const host = $('adventEntry'); if (!host || !live.cal || !live.cal.visible) return;
    const c = live.cal, copy = entryCopy();
    const sig = [c.title, c.tagline, copy.line, copy.button].join('|');
    if (host.dataset.sig === sig && host.firstChild) return;      // niente ridisegni inutili: nessun salto di layout
    host.dataset.sig = sig;
    loadFonts();
    const box = el('section', 'adv-entry'); box.setAttribute('aria-label', c.title);
    const snow = el('canvas', 'adv-snow'); snow.setAttribute('aria-hidden', 'true');
    box.append(snow);
    const ornament = el('div'); ornament.innerHTML = ICON_DOOR; ornament.style.position = 'relative';
    const text = el('div', 'adv-entry__text');
    const h = el('h2', 'adv-entry__title adv-brass'); brandTitle(c.title, h);
    text.append(h, el('p', 'adv-entry__tag', c.tagline), el('p', 'adv-entry__today', copy.line));
    const btn = el('button', 'adv-btn', copy.button); btn.type = 'button'; btn.id = 'advOpenBtn';
    btn.addEventListener('click', () => openCalendar({ autoOpenToday: !!copy.open, opener: btn }));
    box.append(ornament.firstChild, text, btn);
    host.replaceChildren(box);
    if (entrySnow) entrySnow.stop();
    entrySnow = Snow(snow, 26);
    watchEntrySnow(box);
    store.set('bo-adv-v', String(Date.now()));
    document.documentElement.classList.remove('adv-reserve');
  }

  let entryObserver = null, entryVisible = true;
  function watchEntrySnow(box) {
    if (entryObserver) entryObserver.disconnect();
    if (typeof IntersectionObserver !== 'function') { entrySnow.start(); return; }
    entryObserver = new IntersectionObserver(es => { entryVisible = es[0].isIntersecting; syncSnow(); }, { threshold: 0.05 });
    entryObserver.observe(box);
  }
  function syncSnow() {
    const dialogOpen = dialog && dialog.classList.contains('is-open');
    if (entrySnow) { if (entryVisible && !dialogOpen && !document.hidden) entrySnow.start(); else entrySnow.stop(); }
    if (dialogSnow) { if (dialogOpen && !document.hidden) dialogSnow.start(); else dialogSnow.stop(); }
  }

  function hideEntry() {
    const host = $('adventEntry');
    if (host) { host.replaceChildren(); delete host.dataset.sig; }
    if (entrySnow) entrySnow.stop();
    document.documentElement.classList.remove('adv-reserve');
    store.del('bo-adv-v');
    removeToast();
  }

  /* ── avviso del primo accesso della giornata (compatto, si chiude, una volta sola) ─ */
  function removeToast() { const t = document.querySelector('.adv-toast'); if (t) t.remove(); }
  function maybeToast() {
    const c = live.cal;
    if (toastShown || !c || !c.visible || store.get('bo-adv-intro') === c.today) return;
    const d = currentDoor();
    if (!d || d.state !== 'available' || live.opened.has(d.day)) return;
    toastShown = true;
    store.set('bo-adv-intro', c.today);
    setTimeout(() => {
      if (dialog && dialog.classList.contains('is-open')) return;
      const t = el('div', 'adv-toast'); t.setAttribute('role', 'status');
      const p = el('p'); p.append(el('b', null, 'Ogni giorno una sorpresa nuova.'), ' Adesso si apre la casella ' + d.day + '.');
      const open = el('button', 'adv-toast__open', 'Apri'); open.type = 'button';
      const x = el('button', 'adv-toast__x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Chiudi l\'avviso');
      open.addEventListener('click', () => { t.remove(); openCalendar({ autoOpenToday: true, opener: $('advOpenBtn') }); });
      x.addEventListener('click', () => t.remove());
      t.append(p, open, x);
      document.body.append(t);
    }, 1800);
  }

  /* ── finestra del calendario ─────────────────────────────────────────── */
  function buildDialog() {
    if (dialog) return;
    dialog = el('div', 'adv-dialog'); dialog.id = 'advDialog';
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'advTitle');
    const snow = el('canvas', 'adv-snow'); snow.setAttribute('aria-hidden', 'true');
    const sheet = el('div', 'adv-sheet');
    const head = el('header', 'adv-head');
    const close = el('button', 'adv-close', '×'); close.type = 'button'; close.setAttribute('aria-label', 'Chiudi il calendario e torna al menu');
    const title = el('h2', 'adv-title adv-brass'); title.id = 'advTitle'; title.tabIndex = -1;
    const tag = el('p', 'adv-tag');
    head.append(close, title, tag);
    const hint = el('p', 'adv-hint'); hint.setAttribute('role', 'status'); hint.setAttribute('aria-live', 'polite');
    const grid = el('ol', 'adv-grid'); grid.setAttribute('aria-label', 'Caselle del calendario');
    const foot = el('p', 'adv-foot', 'Ogni promozione vale solo nel giorno indicato, con gli orari scritti nella sorpresa. Bevi responsabilmente: le promozioni sulle bevande alcoliche sono riservate ai maggiorenni.');
    sheet.append(head, hint, grid, foot);
    const reveal = el('div', 'adv-reveal');
    const fx = el('div', 'adv-fx'); fx.setAttribute('aria-hidden', 'true');
    dialog.append(snow, sheet, reveal, fx);
    document.body.append(dialog);
    nodes = { sheet, head, close, title, tag, hint, grid, reveal, fx, snow };
    dialogSnow = Snow(snow, 40);

    close.addEventListener('click', () => closeCalendar());
    grid.addEventListener('click', e => { const b = e.target.closest('.door'); if (b) activate(+b.dataset.day); });
    reveal.addEventListener('click', e => { if (e.target === reveal) closeCard(); });
    dialog.addEventListener('keydown', onKeydown);
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (opening) opening.finish();
      else if (nodes.reveal.classList.contains('is-open')) closeCard();
      else closeCalendar();
      return;
    }
    if (e.key !== 'Tab') return;
    const scope = nodes.reveal.classList.contains('is-open') ? nodes.reveal : nodes.sheet;
    const f = [...scope.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')].filter(n => n.offsetParent !== null || n === document.activeElement);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || !scope.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function setInertOthers(on) {
    document.querySelectorAll('body > :not(#advDialog):not(script)').forEach(n => {
      if (on) { if (!n.inert) { n.inert = true; n.dataset.advInert = '1'; } }
      else if (n.dataset.advInert) { n.inert = false; delete n.dataset.advInert; }
    });
  }

  function say(msg) { if (nodes) nodes.hint.textContent = msg || ''; }

  function renderHead() {
    const c = ctx.cal;
    nodes.title.replaceChildren(); nodes.title.removeAttribute('aria-label');
    brandTitle(c.title, nodes.title);
    nodes.tag.textContent = c.tagline;
  }

  function doorLabel(d, cls) {
    const when = longDate(d.date);
    const base = 'Casella ' + d.day + ', ' + when + ', ';
    switch (cls) {
      case 'locked': return base + (d.unlocksAt ? 'si apre oggi alle ' + hm(d.unlocksAt, ctx.cal.timezone) + '.' : 'bloccata, si apre il ' + when + '.');
      case 'available': return base + (d.isToday ? 'oggi, ' : '') + 'da aprire.';
      case 'opened': return base + 'già aperta. Premi per rivedere la sorpresa.';
      case 'expired': return base + 'promozione scaduta. Premi per rivederla.';
      case 'unavailable': return base + 'sorpresa non disponibile al momento.';
      default: return base + 'nessuna sorpresa in questo giorno.';
    }
  }

  function doorEl(d) {
    const opened = d.state === 'available' && ctx.opened.has(d.day);
    const cls = opened ? 'opened' : d.state;
    const b = el('button', 'door door--' + cls);
    b.type = 'button'; b.dataset.day = d.day; b.dataset.state = d.state;
    if (d.isToday) b.classList.add('door--today');
    if (d.state === 'locked') b.setAttribute('aria-disabled', 'true');
    b.setAttribute('aria-label', doorLabel(d, cls));
    const tag = { available: d.isToday ? 'oggi' : 'ancora valida', opened: 'aperta', expired: 'scaduta', unavailable: 'non disponibile' }[cls];
    b.append(el('span', 'door__room'));
    const leaf = el('span', 'door__leaf');
    leaf.append(el('span', 'door__num', String(d.day)));
    if (cls === 'locked') { const l = el('span'); l.innerHTML = ICON_LOCK; leaf.append(l.firstChild); }
    else if (tag) leaf.append(el('span', 'door__tag', tag));
    b.append(leaf, el('span', 'door__glow'));
    return b;
  }

  function renderGrid() {
    if (!nodes || !ctx.cal || !ctx.cal.doors) return;
    const hadFocus = nodes.grid.contains(document.activeElement) ? document.activeElement.dataset.day : null;
    renderHead();
    nodes.grid.replaceChildren(...ctx.cal.doors.map(d => { const li = el('li'); li.append(doorEl(d)); return li; }));
    nodes.grid.classList.remove('is-focus');
    if (hadFocus) { const b = nodes.grid.querySelector('[data-day="' + hadFocus + '"]'); if (b) b.focus(); }
  }

  function openCalendar({ autoOpenToday = false, opener = null } = {}) {
    if (!live.cal || !live.cal.visible) return;
    ctx = live;
    showDialog(opener);
    if (autoOpenToday) { const d = currentDoor(); if (d && d.state === 'available') setTimeout(() => { if (dialog.classList.contains('is-open')) activate(d.day); }, 520); }
  }

  function showDialog(opener) {
    loadFonts();
    loadFx();
    buildDialog();
    syncFxClass();
    removeToast();
    openedFrom = opener || document.activeElement;
    renderGrid(); say('');
    nodes.reveal.classList.remove('is-open'); nodes.reveal.replaceChildren(); nodes.sheet.inert = false;
    setInertOthers(true);
    document.body.classList.add('adv-open');
    dialog.scrollTop = 0;
    dialog.classList.add('is-open');
    try { history.pushState({ boAdv: 1 }, ''); } catch (e) { /* ok */ }
    syncSnow();
    requestAnimationFrame(() => nodes.title.focus({ preventScroll: true }));
  }

  /** Chiude il calendario (e, se serve, torna indietro nella cronologia: il tasto Indietro del telefono lo chiude). */
  function closeCalendar(fromPop) {
    if (!dialog || !dialog.classList.contains('is-open')) return;
    if (!fromPop && history.state && history.state.boAdv) { history.back(); return; }   // il resto lo fa popstate
    if (opening) opening.cancel();
    dialog.classList.remove('is-open');
    document.body.classList.remove('adv-open');
    nodes.reveal.classList.remove('is-open'); nodes.reveal.replaceChildren(); nodes.fx.replaceChildren(); nodes.sheet.inert = false;
    const skip = document.querySelector('.adv-skip'); if (skip) skip.remove();
    setInertOthers(false);
    syncSnow();
    busy = false;
    const back = onDialogClose; onDialogClose = null;
    if (back) back();
    if (openedFrom && document.contains(openedFrom) && openedFrom.focus) openedFrom.focus({ preventScroll: true });
    renderEntry();
  }
  window.addEventListener('popstate', () => { if (dialog && dialog.classList.contains('is-open')) closeCalendar(true); });

  /* ── apertura di una casella ─────────────────────────────────────────── */
  function nudge(d, btn) {
    const when = longDate(d.date);
    say(d.unlocksAt ? 'Questa casella si apre oggi alle ' + hm(d.unlocksAt, ctx.cal.timezone) + '.' : 'Questa casella si apre il ' + when + '.');
    if (btn && !prefersReduced()) { btn.classList.remove('is-nudge'); void btn.offsetWidth; btn.classList.add('is-nudge'); }
  }

  async function activate(day) {
    if (busy || !ctx.cal) return;
    const d = doorOf(day); if (!d) return;
    const btn = nodes.grid.querySelector('[data-day="' + day + '"]');
    if (d.state === 'locked') return nudge(d, btn);
    if (d.state === 'unconfigured') return showNote(d, btn, 'Nessuna sorpresa in questo giorno', d.isToday ? 'Per oggi non c\'è una promozione in programma. Il menu ti aspetta qui sotto, come sempre.' : 'Per questa data non è stata pubblicata nessuna promozione.');
    if (d.state === 'unavailable') return showNote(d, btn, 'Sorpresa non disponibile', 'Il prodotto di questa promozione non è disponibile in questo momento. Riprova più tardi.');

    busy = true;
    let res;
    try { res = await ctx.source.day(day); }
    catch (e) { busy = false; return showNote(d, btn, 'Non riesco a caricare la sorpresa', 'Controlla la connessione e riprova tra poco. Il menu funziona come sempre.'); }
    if (!res || !res.promo) { busy = false; if (!ctx.preview) refresh(); return showNote(d, btn, 'Questa sorpresa non è più disponibile', 'La promozione è appena cambiata. Controlla di nuovo il calendario.'); }

    const view = res.promo;
    if (view.alcohol && !ageOk()) {
      const yes = await askAge();
      if (yes === null) { busy = false; return; }
      if (!yes) { busy = false; return showNote(d, btn, 'Sorpresa riservata ai maggiorenni', 'Questa promozione riguarda una bevanda alcolica. Torna domani per scoprire la prossima sorpresa.'); }
      setAgeOk();
    }
    const replay = ctx.opened.has(day);
    if (fxPromise && !fx) await Promise.race([fxPromise, wait(900)]);      // se gli effetti stanno ancora arrivando, un attimo di pazienza
    if (res.state === 'available' && !replay && !prefersReduced() && btn) await playOpening(btn, view, d);
    else { showCard(view, d, { animate: !prefersReduced() }); }
    busy = false;
  }

  function sparks(btn) {
    if (prefersReduced()) return;
    const r = btn.getBoundingClientRect(), cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.58;
    for (let i = 0; i < 22; i++) {
      const s = el('span', 'adv-spark' + (i % 4 === 0 ? ' adv-spark--star' : ''));
      s.style.left = cx + 'px'; s.style.top = cy + 'px';
      nodes.fx.append(s);
      const a = Math.random() * Math.PI * 2, dist = 40 + Math.random() * 120, dx = Math.cos(a) * dist, dy = Math.sin(a) * dist - 30 - Math.random() * 40;
      const an = s.animate([
        { transform: 'translate(0,0) scale(.4)', opacity: 0 },
        { transform: 'translate(' + dx * 0.4 + 'px,' + dy * 0.4 + 'px) scale(1)', opacity: 1, offset: 0.25 },
        { transform: 'translate(' + dx + 'px,' + (dy + 24) + 'px) scale(.2)', opacity: 0 },
      ], { duration: 1000 + Math.random() * 900, easing: 'cubic-bezier(.2,.7,.3,1)', delay: Math.random() * 160 });
      an.onfinish = () => s.remove();
    }
  }

  /**
   * La sequenza di apertura: 1 la porta si illumina, 2 luce dorata sui bordi, 3 la porta si apre in 3D,
   * 4 scintille discrete, 5 la scheda appare. Un tocco (o il pulsante «Salta») la porta subito alla fine.
   */
  function playOpening(btn, view, d) {
    return new Promise(resolve => {
      const leaf = btn.querySelector('.door__leaf'), glow = btn.querySelector('.door__glow');
      const anims = [], timers = [];
      let done = false, scene = null;
      nodes.grid.classList.add('is-focus'); btn.classList.add('is-chosen');
      const skip = el('button', 'adv-skip', 'Salta l\'animazione'); skip.type = 'button';
      dialog.append(skip);

      const cleanup = () => {
        done = true; opening = null;
        timers.forEach(clearTimeout);
        anims.forEach(a => { try { a.finish(); } catch (e) { /* già finita */ } });
        skip.remove();
        nodes.grid.classList.remove('is-focus');
      };
      const show = () => {                                                // è il momento della scheda (fine animazione o «Salta»)
        if (done) return;
        cleanup();
        showCard(view, d, { animate: true });
        resolve();
      };
      const finish = () => { if (done) return; if (scene) scene.finish(); else show(); };
      opening = { finish, cancel: () => { if (done) return; if (scene) scene.cancel(); cleanup(); resolve(); } };
      skip.addEventListener('click', finish);
      // un tocco qualsiasi salta l'animazione (registrato un attimo dopo, per non raccogliere il tocco che l'ha avviata)
      const tap = () => finish();
      timers.push(setTimeout(() => nodes.sheet.addEventListener('click', tap), 250));
      anims.push({ finish: () => nodes.sheet.removeEventListener('click', tap) });

      if (fxOn()) {
        try { scene = fx.door({ btn, layer: nodes.fx, onReveal: show }); return; }
        catch (e) { console.warn('effetti non disponibili, uso l\'animazione di base', e); scene = null; }
      }
      anims.push(glow.animate([{ opacity: 0.4, transform: 'scale(.96)' }, { opacity: 1, transform: 'scale(1.06)' }], { duration: 650, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' }));
      timers.push(setTimeout(() => {
        btn.classList.add('is-lit');
        anims.push(leaf.animate([{ transform: 'rotateY(0deg)', filter: 'brightness(1)' }, { transform: 'rotateY(-112deg)', filter: 'brightness(.55)' }], { duration: 950, easing: 'cubic-bezier(.22,.8,.2,1)', fill: 'forwards' }));
      }, 380));
      timers.push(setTimeout(() => sparks(btn), 800));
      timers.push(setTimeout(show, 1750));
    });
  }

  /* ── schede (sorpresa, messaggi, domanda sull'età) ───────────────────── */
  function openReveal(card) {
    nodes.reveal.replaceChildren(card);
    if (fxOn()) { try { fx.card(card); } catch (e) { console.warn('animazione scheda non disponibile', e); card.style.visibility = ''; } }
    nodes.reveal.scrollTop = 0;
    nodes.reveal.classList.add('is-open');
    nodes.sheet.inert = true;
    const skip = document.querySelector('.adv-skip'); if (skip) skip.remove();
    requestAnimationFrame(() => { card.classList.add('is-in'); card.focus({ preventScroll: true }); });
  }

  function closeCard() {
    if (!nodes.reveal.classList.contains('is-open')) return;
    nodes.reveal.classList.remove('is-open'); nodes.reveal.replaceChildren(); nodes.fx.replaceChildren();
    nodes.sheet.inert = false;
    const day = ctx.card && ctx.card.day;
    ctx.card = null; busy = false;
    renderGrid();
    const b = day && nodes.grid.querySelector('[data-day="' + day + '"]');
    (b || nodes.title).focus({ preventScroll: true });
    if (pendingAnswer) { const f = pendingAnswer; pendingAnswer = null; f(null); }
  }

  function cardShell(labelId) {
    const card = el('article', 'adv-card'); card.tabIndex = -1; card.setAttribute('aria-labelledby', labelId);
    const x = el('button', 'adv-card__close', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Torna al calendario');
    x.addEventListener('click', closeCard);
    card.append(x);
    return card;
  }
  const stagger = card => [...card.children].forEach((c, i) => c.style.setProperty('--i', i));

  function actions(card, ...btns) { const a = el('div', 'adv-actions'); a.append(...btns); card.append(a); }
  function primary(text, fn) { const b = el('button', 'adv-btn', text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function secondary(text, fn) { const b = el('button', 'adv-btn adv-btn--ghost', text); b.type = 'button'; b.addEventListener('click', fn); return b; }

  function showNote(d, btn, title, text) {
    const card = cardShell('advCardTitle');
    card.append(el('p', 'adv-card__when', 'Casella ' + d.day + ', ' + longDate(d.date)));
    const h = el('h3', 'adv-card__title', title); h.id = 'advCardTitle';
    card.append(h, el('p', 'adv-card__msg', text));
    actions(card, primary('Torna al calendario', closeCard));
    stagger(card); ctx.card = null;
    openReveal(card);
  }

  let pendingAnswer = null;
  function askAge() {
    return new Promise(resolve => {
      pendingAnswer = resolve;
      const card = cardShell('advCardTitle');
      const h = el('h3', 'adv-card__title', 'Prima di aprire, una domanda'); h.id = 'advCardTitle';
      card.append(h, el('p', 'adv-card__lead', 'Questa sorpresa riguarda una bevanda alcolica. Hai almeno 18 anni?'));
      const answer = v => () => { pendingAnswer = null; nodes.reveal.classList.remove('is-open'); nodes.reveal.replaceChildren(); nodes.sheet.inert = false; resolve(v); };
      actions(card, primary('Sì, ho 18 anni o più', answer(true)), secondary('No', answer(false)));
      stagger(card);
      openReveal(card);
    });
  }

  function showCard(view, d, { animate = true } = {}) {
    const tz = ctx.cal.timezone, past = !view.valid;
    if (!past && d.state === 'available' && !ctx.opened.has(d.day)) { ctx.opened.add(d.day); saveOpened(); }
    const card = cardShell('advCardTitle');
    if (past) card.classList.add('adv-card--past');

    card.append(el('p', 'adv-card__when', 'Casella ' + d.day + ', ' + longDate(view.date)));
    if (past) card.append(el('span', 'adv-card__ribbon', 'Promozione non più valida'));
    const h = el('h3', 'adv-card__title', view.title || 'Sorpresa del giorno'); h.id = 'advCardTitle';
    card.append(h);
    if (view.description) card.append(el('p', 'adv-card__lead', view.description));

    const p = view.product, img = view.image || (p && p.image);
    if (p || img) {
      const offer = el('div', 'adv-offer' + (p ? '' : ' adv-offer--solo'));
      if (img) {
        const th = el('div', 'adv-offer__thumb is-lamp');
        const im = el('img'); im.src = img; im.alt = p ? p.name : (view.title || ''); im.decoding = 'async';
        im.onerror = () => { th.remove(); if (!p) offer.remove(); else offer.style.gridTemplateColumns = '1fr'; };
        th.append(im); offer.append(th);
      }
      if (p) {
        const info = el('div');
        info.append(el('h4', 'adv-offer__style', p.headline || p.name));
        if (p.headline && p.headline.trim().toLowerCase() !== p.name.trim().toLowerCase()) info.append(el('p', 'adv-offer__name', p.name));
        if (p.maker || p.abv != null) {
          const meta = el('p', 'adv-offer__meta');
          if (p.maker) meta.append(el('span', 'brewery', p.maker));
          if (p.abv != null) meta.append((p.maker ? ' · ' : '') + String(p.abv).replace('.', ',') + '% vol');
          info.append(meta);
        }
        if (p.description) info.append(el('p', 'adv-offer__desc', p.description));
        offer.append(info);
      }
      card.append(offer);
    }

    const pr = view.pricing;
    if (pr || view.badge) {
      const box = el('div', 'adv-price');
      if (pr) box.append(el('span', 'adv-price__off', '-' + pr.percentOff + '%'));
      else box.append(el('span', 'adv-price__off', view.badge));
      if (pr) {
        const lines = el('div', 'adv-price__lines');
        pr.lines.forEach(l => {
          const row = el('div', 'adv-price__line');
          if (pr.lines.length > 1 && l.label) row.append(el('span', 'adv-price__label', l.label));
          const nv = el('b', 'adv-price__new');
          const vis = el('span', null, eur(l.final)); vis.setAttribute('aria-hidden', 'true');       // la parte che «scende»
          nv.append(vis, el('span', 'adv-sr', eur(l.final)));                                      // il valore giusto per gli screen reader
          if (!past) { nv.dataset.from = l.original; nv.dataset.to = l.final; }
          row.append(el('s', 'adv-price__old', eur(l.original)), nv);
          lines.append(row);
        });
        box.append(lines);
      }
      card.append(box);
    }

    card.append(el('p', 'adv-valid', validityText(view, tz)));
    if (view.terms) card.append(el('p', 'adv-terms', view.terms));
    if (view.alcohol) {
      const r = el('p', 'adv-resp'); r.append(el('span', 'adv-resp__age', '18+'), el('span', null, 'Bevi responsabilmente. Promozione riservata ai maggiorenni.'));
      card.append(r);
    }
    actions(card, primary('Torna al menu', () => closeCalendar()), secondary('Torna al calendario', closeCard));

    stagger(card);
    ctx.card = { day: d.day, rev: view.rev, state: d.state };
    openReveal(card);
    if (!animate) card.classList.add('is-in');
    say(past ? '' : 'Casella ' + d.day + ' aperta.');
  }

  /* ── aggiornamenti: socket, mezzanotte, ritorno sulla pagina ────────── */
  function applyCalendar(data) {
    if (!data || typeof data !== 'object') return;
    const first = !live.cal;
    live.cal = data;
    if (data.serverNow) offset = Date.parse(data.serverNow) - Date.now();
    if (first || !live.opened.size) loadOpened();
    if (!data.visible) {
      hideEntry();
      if (ctx === live && dialog && dialog.classList.contains('is-open')) closeCalendar();
      schedule();
      return;
    }
    renderEntry();
    if (ctx === live && dialog && dialog.classList.contains('is-open')) { renderGrid(); checkCardFresh(); }
    maybeToast();
    schedule();
  }

  // mentre una sorpresa è aperta e l'admin la modifica (o scade a mezzanotte), la scheda si aggiorna da sola
  async function checkCardFresh() {
    const c = ctx.card; if (!c || ctx !== live) return;
    const d = doorOf(c.day); if (!d) return;
    if (d.rev === c.rev && d.state === c.state) return;
    try {
      const res = await live.source.day(c.day);
      if (!ctx.card || ctx.card.day !== c.day) return;
      if (res && res.promo) { showCard(res.promo, doorOf(c.day), { animate: false }); say('Questa sorpresa è stata aggiornata.'); }
      else { closeCard(); say('Questa sorpresa non è più disponibile.'); }
    } catch (e) { /* alla prossima notifica */ }
  }

  function refresh() {
    return getJson(API + '/calendar').then(j => applyCalendar(j.data)).catch(() => { schedule(60000); });
  }

  function schedule(forceMs) {
    clearTimeout(refreshTimer);
    let delay = forceMs;
    if (delay == null) {
      const c = live.cal;
      if (c && c.nextChangeAt) delay = Date.parse(c.nextChangeAt) - (Date.now() + offset) + 800 + Math.random() * 2500;   // sfalsa i telefoni: niente raffica sul server
      else delay = 5 * 60 * 1000;
      delay = Math.min(Math.max(delay, 5000), 6 * 3600 * 1000);
    }
    refreshTimer = setTimeout(refresh, delay);
  }

  document.addEventListener('visibilitychange', () => {
    document.documentElement.classList.toggle('adv-paused', document.hidden);
    syncSnow();
    if (!document.hidden && live.cal) refresh();
  });

  /* ── anteprima per l'admin: stesso identico calendario, in una data scelta ─ */
  function preview({ calendar, days, openDay } = {}) {
    if (!calendar || !calendar.doors) return false;
    const saved = { ctx };
    ctx = { cal: calendar, preview: true, opened: new Set(), age: false, card: null,
      source: { day: n => Promise.resolve({ state: (calendar.doors.find(d => d.day === n) || {}).state, day: n, promo: days && days[n] || null }) } };
    onDialogClose = () => { ctx = saved.ctx; };
    showDialog(document.activeElement);
    say('Anteprima per l\'admin: nessun dato viene salvato.');
    if (openDay) setTimeout(() => activate(openDay), 500);
    return true;
  }

  /* ── avvio ───────────────────────────────────────────────────────────── */
  function init() {
    try {
      if (!$('adventEntry')) return;
      const sock = window.blackoutSocket;
      if (sock && sock.on) sock.on('advent_aggiornato', data => { try { applyCalendar(data); } catch (e) { console.warn('advent', e); } });
      refresh();
    } catch (e) { console.warn('Calendario non avviato:', e); }
  }

  window.BlackoutAdvent = { init, openCalendar, preview, _state: () => ({ live, ctx }) };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
