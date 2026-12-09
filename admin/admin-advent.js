/* Pannello admin — Calendario dell'Avvento.
 * Si carica dopo il login di admin-cibo-drink.html e usa solo le API /api/admin/advent/*.
 * Tutto il testo arriva dal server e finisce nel DOM con textContent: nessun innerHTML.
 */
(function () {
  'use strict';

  const API = '/api/admin/advent';
  const STATUS = {
    missing: ['Mancante', 'st-missing'], draft: ['Bozza', 'st-draft'], disabled: ['Disattivata', 'st-off'],
    scheduled: ['Programmata', 'st-sched'], live: ['In corso', 'st-live'], expired: ['Scaduta', 'st-exp'],
  };
  const WEEKDAYS = [['mon', 'Lunedì'], ['tue', 'Martedì'], ['wed', 'Mercoledì'], ['thu', 'Giovedì'], ['fri', 'Venerdì'], ['sat', 'Sabato'], ['sun', 'Domenica']];
  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

  let env = null;              // { getPassword, socket, notify }
  let data = null;             // overview dal server
  let catalog = null;          // prodotti selezionabili
  let root = null, modal = null, busy = false, refetchTimer = null, listening = false;

  const eur = v => '€' + Number(v).toFixed(2).replace('.', ',');
  const shortDate = ymd => { const [, m, d] = ymd.split('-').map(Number); return d + ' ' + MESI[m - 1]; };
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') e[k] = !!v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
    return e;
  }

  async function api(path, opts = {}) {
    const res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: { 'X-Admin-Password': env.getPassword(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch (e) { /* risposta non JSON */ }
    if (!res.ok || !json || json.success === false) throw new Error((json && json.message) || 'Errore del server (' + res.status + ')');
    return json;
  }

  /* ── pagina ──────────────────────────────────────────────────────────── */
  function ensureRoot() {
    if (root) return;
    root = h('div', { class: 'sec-card adv-admin', id: 'cardAdvent' });
    const main = document.querySelector('.main');
    main.insertBefore(root, main.firstChild);
  }

  async function load(quiet) {
    try {
      const json = await api('');
      data = json.data;
      render();
    } catch (e) {
      if (!quiet) env.notify(e.message, 'error');
      if (!data) { ensureRoot(); root.replaceChildren(head('Non riesco a caricare il calendario', e.message)); }
    }
  }

  function head(title, sub, ...actions) {
    return h('div', { class: 'sec-card-header' },
      h('div', null, h('span', { class: 'sec-card-title', text: title }), h('div', { class: 'sec-card-subtitle', text: sub || '' })),
      h('div', { class: 'adv-admin__actions' }, actions));
  }

  const btn = (text, cls, fn, extra) => h('button', { type: 'button', class: 'btn ' + cls, text, onclick: fn, ...(extra || {}) });

  function render() {
    ensureRoot();
    if (!data.ready) {
      root.replaceChildren(
        head('🎄 Calendario dell\'Avvento', 'Non ancora attivato nel database'),
        h('div', { class: 'sec-card-body' }, h('p', { class: 'adv-note adv-note--warn', text: 'Le tabelle del calendario non esistono ancora. Apri Supabase → SQL Editor ed esegui il file supabase/advent_calendar.sql, poi ricarica questa pagina. Intanto il menu dei clienti funziona normalmente.' })));
      return;
    }
    const s = data.settings;
    const counts = { live: 0, scheduled: 0, draft: 0, missing: 0 };
    data.days.forEach(d => { if (counts[d.status] !== undefined) counts[d.status]++; });
    const visible = data.campaignVisible;
    const sub = !s.enabled ? 'Campagna SPENTA: i clienti non vedono nulla'
      : visible ? 'Campagna visibile ai clienti — oggi: casella ' + (data.days.find(d => d.date === data.today) || { day: '—' }).day
      : 'Campagna attiva ma fuori periodo (' + shortDate(s.startDate) + ' – ' + shortDate(s.endDate) + ')';

    const kill = s.enabled
      ? btn('Spegni subito il calendario', 'btn-danger', () => setEnabled(false), { title: 'Interruttore di emergenza: lo nasconde a tutti i clienti in pochi secondi' })
      : btn('Riaccendi il calendario', 'btn-primary', () => setEnabled(true));

    const previewAt = h('input', { type: 'datetime-local', id: 'advPreviewAt', value: data.today + 'T12:00', 'aria-label': 'Data e ora di anteprima (ora di Roma)' });
    const withDrafts = h('input', { type: 'checkbox', id: 'advPreviewDrafts', checked: true });

    root.replaceChildren(
      head('🎄 Calendario dell\'Avvento', sub, kill, btn('Impostazioni', 'btn-ghost', toggleSettings)),
      h('div', { class: 'sec-card-body' },
        h('div', { class: 'adv-admin__stats' },
          stat(counts.live, 'in corso'), stat(counts.scheduled, 'programmate'), stat(counts.draft, 'in bozza'), stat(counts.missing, 'da creare')),
        h('div', { class: 'adv-admin__preview' },
          h('label', { for: 'advPreviewAt', text: 'Anteprima come la vedrebbero i clienti il' }), previewAt,
          h('label', { class: 'adv-admin__check' }, withDrafts, ' includi le bozze'),
          btn('Apri anteprima', 'btn-ghost', () => previewCalendar(previewAt.value, withDrafts.checked))),
        h('p', { class: 'adv-note', text: 'L\'anteprima usa l\'orario di Roma, non cambia nulla per i clienti e non salva niente. Un cliente non può sbloccare una casella cambiando la data del telefono: l\'orario lo decide il server.' }),
        h('div', { class: 'adv-admin__settings hidden', id: 'advSettings' }),
        h('div', { class: 'adv-admin__grid' }, data.days.map(dayTile))));
  }

  const stat = (n, label) => h('div', { class: 'adv-stat' }, h('b', { text: String(n) }), h('span', { text: label }));

  function dayTile(d) {
    const [label, cls] = STATUS[d.status] || STATUS.missing;
    const p = d.promo, pr = d.pricing;
    const priceLine = pr && pr.lines && pr.lines.length ? pr.lines.map(l => eur(l.final)).join(' · ') + '  (−' + pr.percentOff + '%)' : '';
    const tile = h('button', { type: 'button', class: 'adv-tile ' + cls + (d.date === data.today ? ' is-today' : ''), onclick: () => openEditor(d.day),
      'aria-label': 'Casella ' + d.day + ', ' + shortDate(d.date) + ': ' + label.toLowerCase() + (p ? ', ' + p.title : '') },
      h('span', { class: 'adv-tile__n', text: String(d.day) }),
      h('span', { class: 'adv-tile__date', text: shortDate(d.date) + (d.date === data.today ? ' · oggi' : '') }),
      h('span', { class: 'adv-chip ' + cls, text: label }),
      h('span', { class: 'adv-tile__title', text: p ? p.title : 'Nessuna sorpresa' }),
      d.product ? h('span', { class: 'adv-tile__sub', text: d.product.name }) : null,
      priceLine ? h('span', { class: 'adv-tile__price', text: priceLine }) : null,
      d.warnings && d.warnings.length ? h('span', { class: 'adv-tile__warn', text: '⚠ ' + d.warnings[0] }) : null);
    return tile;
  }

  /* ── azioni sulla campagna ───────────────────────────────────────────── */
  async function setEnabled(on) {
    if (!on && !confirm('Spegnere subito il calendario? I clienti non vedranno più nulla (banner compreso) finché non lo riaccendi.')) return;
    try { data = (await api('/settings', { method: 'PUT', body: { enabled: on } })).data; render(); env.notify(on ? 'Calendario riacceso' : 'Calendario spento', 'success'); }
    catch (e) { env.notify(e.message, 'error'); }
  }

  function toggleSettings() {
    const box = document.getElementById('advSettings');
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    const s = data.settings, f = {}, wd = {};
    const field = (key, label, type, value, attrs) => h('div', { class: 'form-group' }, h('label', { for: 'advs-' + key, text: label }), (f[key] = h('input', { id: 'advs-' + key, type, value, ...(attrs || {}) })));
    box.replaceChildren(
      h('div', { class: 'add-form-title', text: 'Impostazioni della campagna' }),
      h('div', { class: 'add-form-grid' },
        field('title', 'Nome della campagna', 'text', s.title, { maxlength: 60 }),
        field('tagline', 'Sottotitolo', 'text', s.tagline, { maxlength: 100 }),
        field('startDate', 'Primo giorno', 'date', s.startDate),
        field('endDate', 'Ultimo giorno', 'date', s.endDate),
        field('year', 'Anno', 'number', s.year, { min: 2000, max: 2100 }),
        field('timezone', 'Fuso orario', 'text', s.timezone),
        field('defaultStartTime', 'Le sorprese si aprono alle', 'time', s.defaultStartTime),
        field('defaultClosingTime', 'Finiscono alle (del giorno dopo)', 'time', s.defaultClosingTime)),
      h('div', { class: 'add-form-title', text: 'Chiusura per giorno della settimana' }),
      h('div', { class: 'add-form-grid' }, ...WEEKDAYS.map(([k, label]) => {
        const input = h('input', { id: 'advs-wd-' + k, type: 'time', value: (s.weekdayClosing || {})[k] || '' });
        wd[k] = input;
        return h('div', { class: 'form-group' }, h('label', { for: 'advs-wd-' + k, text: label }), input);
      })),
      h('p', { class: 'adv-note', text: 'Se un giorno resta vuoto vale l\'orario «Finiscono alle» qui sopra. Ogni sorpresa dura fino alla chiusura del pub di quella sera.' }),
      h('p', { class: 'adv-note', text: 'Con 00:00 ogni promozione vale fino a mezzanotte. Metti per esempio 02:00 se il pub resta aperto dopo mezzanotte: la promozione del giorno dopo parte comunque alla sua ora. Dopo l\'ultimo giorno il calendario sparisce da solo.' }),
      h('div', { class: 'add-form-row' },
        btn('Salva impostazioni', 'btn-primary', async () => {
          const body = {}; for (const k of Object.keys(f)) body[k] = k === 'year' ? Number(f[k].value) : f[k].value;
          body.weekdayClosing = {}; for (const k of Object.keys(wd)) body.weekdayClosing[k] = wd[k].value;
          try { data = (await api('/settings', { method: 'PUT', body })).data; render(); env.notify('Impostazioni salvate', 'success'); } catch (e) { env.notify(e.message, 'error'); }
        }),
        btn('Chiudi', 'btn-ghost', () => box.classList.add('hidden'))));
    box.classList.remove('hidden');
  }

  async function previewCalendar(at, includeDrafts) {
    if (!at) return env.notify('Scegli data e ora per l\'anteprima', 'error');
    try {
      const r = (await api('/preview', { method: 'POST', body: { at: at.slice(0, 16), includeDrafts } })).data;
      if (!window.BlackoutAdvent || !window.BlackoutAdvent.preview(r)) throw new Error('L\'anteprima non è disponibile');
    } catch (e) { env.notify(e.message, 'error'); }
  }

  /* ── editor di una casella ───────────────────────────────────────────── */
  async function loadCatalog() {
    if (catalog) return catalog;
    catalog = (await api('/products')).data;
    return catalog;
  }

  function closeEditor() {
    if (!modal) return;
    modal.remove(); modal = null;
    document.body.classList.remove('adv-modal-open');
  }

  /** Prezzo calcolato come lo calcola il server (centesimi interi). Solo per l'anteprima nel form: ciò che vale è la risposta del server. */
  function calc(product, type, value) {
    if (!product || type === 'none' || value === '' || isNaN(Number(value))) return null;
    const v = Number(String(value).replace(',', '.'));
    return product.lines.map(l => {
      const cents = Math.round(l.price * 100);
      const fin = type === 'percent' ? Math.round(cents * (100 - v) / 100) : Math.round(v * 100);
      return { label: l.label, original: cents / 100, final: fin / 100, bad: fin < 0 || fin >= cents && type === 'fixed_price' };
    });
  }

  async function openEditor(day) {
    if (busy) return;
    let products;
    try { products = await loadCatalog(); } catch (e) { return env.notify('Non riesco a leggere il menu: ' + e.message, 'error'); }
    const d = data.days.find(x => x.day === day), p = d.promo;
    const state = {
      product: p && p.product ? products.find(x => x.source === p.product.source && x.id === p.product.id) || null : null,
      custom: !!(p && !p.product),
    };
    const f = {};
    const set = (key, el) => (f[key] = el);

    const productBox = h('div', { class: 'adv-pick' });
    const priceBox = h('div', { class: 'adv-calc', 'aria-live': 'polite' });
    const discountRow = h('div', { class: 'adv-row' });

    function paintPrice() {
      const lines = calc(state.product, f.discount_type.value, f.discount_value.value);
      priceBox.replaceChildren();
      if (!state.product) { priceBox.append(h('span', { class: 'adv-calc__hint', text: state.custom ? 'Promozione personalizzata: nessun prezzo calcolato.' : 'Scegli un prodotto dal menu.' })); return; }
      if (state.product.unsupportedPricing) { priceBox.append(h('span', { class: 'adv-calc__bad', text: 'Questo prodotto non ha un prezzo unico (es. vini): usa una promozione personalizzata.' })); return; }
      if (!lines) { priceBox.append(h('span', { class: 'adv-calc__hint', text: 'Prezzo originale: ' + state.product.lines.map(l => (l.label ? l.label + ' ' : '') + eur(l.price)).join(' · ') + '. Nessuno sconto.' })); return; }
      lines.forEach(l => priceBox.append(h('div', { class: l.bad ? 'adv-calc__bad' : '' },
        l.label ? l.label + ': ' : '', h('s', { text: eur(l.original) }), ' → ', h('b', { text: l.bad ? 'valore non valido' : eur(l.final) }))));
    }

    function paintProduct() {
      productBox.replaceChildren();
      if (state.custom) {
        productBox.append(h('p', { class: 'adv-note', text: 'Promozione personalizzata, senza prodotto: serve una descrizione.' }),
          btn('Scegli un prodotto del menu', 'btn-ghost btn-sm', () => { state.custom = false; paintProduct(); paintPrice(); }));
        discountRow.classList.add('hidden'); return;
      }
      discountRow.classList.remove('hidden');
      if (state.product) {
        const q = state.product;
        productBox.append(h('div', { class: 'adv-pick__chosen' },
          q.image ? h('img', { src: q.image, alt: '', width: 44, height: 44 }) : null,
          h('div', null, h('b', { text: q.name }), h('div', { class: 'adv-pick__meta', text: [q.kind === 'spina' ? 'Alla spina' : q.kind === 'lattina' ? 'Birra in lattina/bottiglia' : 'Menu', q.maker, q.available ? null : 'NON DISPONIBILE'].filter(Boolean).join(' · ') })),
          btn('Cambia', 'btn-ghost btn-sm', () => { state.product = null; paintProduct(); paintPrice(); })));
        if (q.alcoholic && f.is_alcohol) f.is_alcohol.checked = true;
        return;
      }
      const search = h('input', { type: 'search', placeholder: 'Cerca nel menu (es. Bush, Negroni…)', 'aria-label': 'Cerca un prodotto del menu' });
      const list = h('ul', { class: 'adv-pick__list', role: 'listbox', 'aria-label': 'Prodotti trovati' });
      const fill = () => {
        const t = search.value.trim().toLowerCase();
        const found = products.filter(x => !t || [x.name, x.maker, x.style].filter(Boolean).join(' ').toLowerCase().includes(t)).slice(0, 40);
        list.replaceChildren(...(found.length ? found.map(x => h('li', null, h('button', { type: 'button', role: 'option',
          onclick: () => { state.product = x; paintProduct(); paintPrice(); } },
          h('b', { text: x.name }), h('span', { text: ' ' + [x.maker, x.lines.length ? eur(x.lines[0].price) : null, x.available ? null : 'non disponibile'].filter(Boolean).join(' · ') })))) : [h('li', { class: 'adv-pick__empty', text: 'Nessun prodotto trovato.' })]));
      };
      search.addEventListener('input', fill); fill();
      productBox.append(search, list, btn('Nessun prodotto: promozione personalizzata', 'btn-ghost btn-sm', () => { state.custom = true; paintProduct(); paintPrice(); }));
    }

    const dayOptions = data.days.map(x => h('option', { value: x.day, selected: x.day === day, disabled: x.day !== day && !!x.promo, text: x.day + ' · ' + shortDate(x.date) + (x.promo && x.day !== day ? ' (occupata)' : '') }));
    const input = (key, label, el, hint) => h('div', { class: 'form-group' }, h('label', { for: 'adve-' + key, text: label }), set(key, Object.assign(el, { id: 'adve-' + key })), hint ? h('div', { class: 'adv-hint', text: hint }) : null);

    const form = h('form', { class: 'adv-editor', novalidate: true },
      input('target_day', 'Giorno della sorpresa', h('select', null, dayOptions)),
      input('title', 'Titolo (quello che leggono i clienti)', h('input', { type: 'text', maxlength: 80, value: p ? p.title : '' })),
      input('description', 'Descrizione', h('textarea', { maxlength: 400, text: p ? p.description : '' })),
      h('div', { class: 'form-group' }, h('label', { text: 'Prodotto' }), productBox),
      (discountRow.append(
        input('discount_type', 'Sconto', h('select', null,
          h('option', { value: 'none', text: 'Nessuno sconto', selected: !p || p.discount_type === 'none' }),
          h('option', { value: 'percent', text: 'Percentuale (%)', selected: p && p.discount_type === 'percent' }),
          h('option', { value: 'fixed_price', text: 'Prezzo fisso (€)', selected: p && p.discount_type === 'fixed_price' }))),
        input('discount_value', 'Valore', h('input', { type: 'number', step: '0.01', min: '0', inputmode: 'decimal', value: p && p.discount_value != null ? p.discount_value : '' }), '1–90 per la percentuale; il prezzo fisso deve essere sotto quello del menu.')), discountRow),
      h('div', { class: 'form-group' }, priceBox),
      input('badge_text', 'Etichetta (facoltativa, es. «Solo stasera»)', h('input', { type: 'text', maxlength: 24, value: p ? p.badge_text : '' })),
      input('image_url', 'Immagine (facoltativa — se vuota si usa quella del prodotto)', h('input', { type: 'text', placeholder: '/images/… oppure https://…', value: p ? p.image_url : '' })),
      input('terms', 'Termini e condizioni', h('textarea', { maxlength: 600, text: p ? p.terms : '' }), 'Es. «Promozione valida il 1° dicembre. Riservata ai maggiorenni.»'),
      h('div', { class: 'adv-row' },
        input('start_time', 'Inizia alle', h('input', { type: 'time', value: p && p.start_time ? p.start_time : '' }), 'Vuoto = ' + data.settings.defaultStartTime),
        input('end_time', 'Finisce alle', h('input', { type: 'time', value: p && p.end_time ? p.end_time : '' }), 'Vuoto = ' + (data.settings.defaultClosingTime === '00:00' ? 'mezzanotte' : data.settings.defaultClosingTime))),
      h('label', { class: 'adv-admin__check' }, set('end_next_day', h('input', { type: 'checkbox', checked: p ? p.end_next_day : false })), ' L\'orario di fine è dopo mezzanotte (giorno dopo)'),
      h('label', { class: 'adv-admin__check' }, set('is_alcohol', h('input', { type: 'checkbox', checked: p ? p.is_alcohol : false })), ' Contiene alcol (chiede la maggiore età ai clienti)'),
      h('label', { class: 'adv-admin__check' }, set('enabled', h('input', { type: 'checkbox', checked: p ? p.enabled : true })), ' Attiva (togli la spunta per sospenderla senza cancellarla)'),
      h('p', { class: 'adv-editor__status', text: p ? 'Stato attuale: ' + STATUS[d.status][0] + (d.warnings.length ? ' — ' + d.warnings.join(' ') : '') : 'Nuova sorpresa — salvata come bozza non è visibile ai clienti.' }));

    const body = status => {
      const b = {
        title: f.title.value, description: f.description.value, badge_text: f.badge_text.value, image_url: f.image_url.value, terms: f.terms.value,
        product: state.product ? { source: state.product.source, id: state.product.id } : null,
        discount_type: state.product ? f.discount_type.value : 'none', discount_value: state.product && f.discount_type.value !== 'none' ? f.discount_value.value : null,
        start_time: f.start_time.value, end_time: f.end_time.value, end_next_day: f.end_next_day.checked,
        is_alcohol: f.is_alcohol.checked, enabled: f.enabled.checked, status, target_day: Number(f.target_day.value),
      };
      return b;
    };

    async function save(status) {
      if (busy) return; busy = true; saveBtns.forEach(x => (x.disabled = true));
      try {
        const r = await api('/promotions/' + day, { method: 'PUT', body: body(status) });
        data = r.data; closeEditor(); render();
        env.notify(status === 'published' ? 'Sorpresa pubblicata' : 'Bozza salvata', 'success');
      } catch (e) { errBox.textContent = e.message; errBox.classList.remove('hidden'); errBox.focus(); }
      finally { busy = false; saveBtns.forEach(x => (x.disabled = false)); }
    }

    async function remove() {
      if (!confirm('Eliminare la sorpresa della casella ' + day + '? Non si può annullare.')) return;
      try { data = (await api('/promotions/' + day, { method: 'DELETE' })).data; closeEditor(); render(); env.notify('Sorpresa eliminata', 'success'); }
      catch (e) { errBox.textContent = e.message; errBox.classList.remove('hidden'); }
    }

    async function customerPreview() {
      try {
        const date = data.days.find(x => x.day === Number(f.target_day.value)).date;
        const b = body('published'); b.day = Number(f.target_day.value);
        const at = date + 'T' + (f.start_time.value || data.settings.defaultStartTime || '00:00');
        const r = (await api('/preview', { method: 'POST', body: { at, promo: { ...b, enabled: true } } })).data;
        closeEditor();
        if (!window.BlackoutAdvent || !window.BlackoutAdvent.preview({ ...r, openDay: b.day })) throw new Error('L\'anteprima non è disponibile');
      } catch (e) { errBox.textContent = e.message; errBox.classList.remove('hidden'); }
    }

    const errBox = h('p', { class: 'adv-error hidden', role: 'alert', tabindex: '-1' });
    const saveBtns = [
      btn('Salva bozza', 'btn-ghost', () => save('draft')),
      btn(p && p.status === 'published' ? 'Salva modifiche' : 'Salva e pubblica', 'btn-primary', () => save('published')),
    ];
    const close = btn('Chiudi', 'btn-ghost', closeEditor);
    modal = h('div', { class: 'adv-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'advEditorTitle',
      onkeydown: e => { if (e.key === 'Escape') closeEditor(); }, onclick: e => { if (e.target === modal) closeEditor(); } },
      h('div', { class: 'adv-modal__box' },
        h('div', { class: 'adv-modal__head' }, h('h3', { id: 'advEditorTitle', text: 'Casella ' + day + ' · ' + shortDate(d.date) }), close),
        form, errBox,
        h('div', { class: 'adv-modal__foot' },
          p ? btn('Elimina', 'btn-danger', remove) : null,
          btn('Anteprima cliente', 'btn-ghost', customerPreview),
          h('span', { class: 'adv-modal__spacer' }), ...saveBtns)));
    form.addEventListener('submit', e => e.preventDefault());
    form.addEventListener('input', paintPrice);
    document.body.append(modal); document.body.classList.add('adv-modal-open');
    paintProduct(); paintPrice();
    f.title.focus();
  }

  /* ── avvio ───────────────────────────────────────────────────────────── */
  function init(options) {
    env = options;
    load();
    if (!listening && env.socket && env.socket.on) {
      listening = true;
      env.socket.on('admin_advent_changed', () => {            // un altro admin (o il database) ha cambiato qualcosa
        if (!env.getPassword() || modal) return;               // non rovinare un form aperto
        clearTimeout(refetchTimer); refetchTimer = setTimeout(() => load(true), 400);
      });
    }
  }
  function reset() { data = null; catalog = null; closeEditor(); if (root) { root.remove(); root = null; } }

  window.AdminAdvent = { init, reload: () => load(), reset };
})();
