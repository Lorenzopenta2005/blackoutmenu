'use strict';
// Test della logica del Calendario dell'Avvento. Si eseguono con: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../advent-core');

const S = core.normalizeSettings(null);           // default: 1–24 dicembre 2026, Europe/Rome
const rome = (ymd, hm = '12:00') => { const p = core.parseYmd(ymd), t = core.parseHm(hm); return core.zonedToUtc(p.y, p.m, p.d, t.h, t.mi, 'Europe/Rome'); };

const BUSH = core.normalizeBeer({
  id: 74, formato: 'lattina', nome: 'BUSH DE NOËL', birrificio: 'DUBUISSON', tipologia: 'Belgian Strong Ale',
  gradazione_alcolica: 12.0, prezzo_unico: 6.0, disponibile: true, analcolico: false, gluten_free: false, immagine_url: '/images/noel.png',
});
const bushPromo = (over = {}) => ({
  id: 'x1', campaign_year: 2026, calendar_day: 1, beer_id: 74, menu_item_id: null,
  title: 'La prima sorpresa del Blackout.', description: 'Oggi la Bush è a metà prezzo.',
  discount_type: 'percent', discount_value: 50, terms: 'Promozione valida il 1° dicembre.',
  is_alcohol: true, starts_at: null, expires_at: null, status: 'published', enabled: true, ...over,
});
const cal = (at, promos = [bushPromo()], products = [BUSH], settings = S) => core.computeCalendar({
  settings, now: at,
  promos: new Map(promos.map(p => [p.calendar_day, p])),
  products: new Map(products.map(p => [p.key, p])),
});
const stateOf = (c, day) => c.doors.find(d => d.day === day).state;

// ── Fuso orario ──────────────────────────────────────────────────────────────

test('Europe/Rome: 1 dicembre 00:00 locale = 30 novembre 23:00 UTC (ora solare)', () => {
  assert.equal(rome('2026-12-01', '00:00').toISOString(), '2026-11-30T23:00:00.000Z');
});
test('Europe/Rome: gestisce l\'ora legale estiva e i due cambi d\'ora', () => {
  assert.equal(rome('2026-07-01', '00:00').toISOString(), '2026-06-30T22:00:00.000Z');       // CEST (+2)
  assert.equal(rome('2026-03-29', '12:00').toISOString(), '2026-03-29T10:00:00.000Z');       // dopo il cambio di marzo
  assert.equal(rome('2026-10-25', '12:00').toISOString(), '2026-10-25T11:00:00.000Z');       // dopo il cambio di ottobre
});
test('todayYmd usa il giorno di Roma, non quello UTC', () => {
  assert.equal(core.todayYmd(new Date('2026-11-30T23:30:00Z')), '2026-12-01');
  assert.equal(core.todayYmd(new Date('2026-12-01T22:59:59Z')), '2026-12-01');
  assert.equal(core.todayYmd(new Date('2026-12-01T23:00:00Z')), '2026-12-02');
});
test('date e orari non validi vengono rifiutati', () => {
  assert.equal(core.parseYmd('2026-02-30'), null);
  assert.equal(core.parseYmd('2026-13-01'), null);
  assert.equal(core.parseYmd('01/12/2026'), null);
  assert.equal(core.parseHm('24:00'), null);
  assert.equal(core.parseHm('12:60'), null);
  assert.deepEqual(core.parseHm('02:30'), { h: 2, mi: 30 });
});

// ── Impostazioni ─────────────────────────────────────────────────────────────

test('impostazioni di default: 24 caselle dal 1 al 24 dicembre 2026', () => {
  assert.equal(core.doorCount(S), 24);
  assert.equal(core.dayDate(S, 1), '2026-12-01');
  assert.equal(core.dayDate(S, 24), '2026-12-24');
  assert.equal(S.timezone, 'Europe/Rome');
});
test('impostazioni rovinate nel database tornano ai default', () => {
  const s = core.normalizeSettings({ start_date: 'boh', end_date: null, timezone: 'Marte/Olimpo', title: '  ' });
  assert.equal(s.startDate, '2026-12-01');
  assert.equal(s.timezone, 'Europe/Rome');
  assert.equal(s.title, 'BLACKOUT CHRISTMAS');
});
test('modifica impostazioni: validazioni', () => {
  assert.throws(() => core.validateSettingsInput({ timezone: 'Marte/Olimpo' }, S), /Fuso orario/);
  assert.throws(() => core.validateSettingsInput({ endDate: '2026-11-01' }, S), /non può precedere/);
  assert.throws(() => core.validateSettingsInput({ endDate: '2027-01-10' }, S), /al massimo 24/);
  assert.throws(() => core.validateSettingsInput({ year: 2027 }, S), /anno/i);
  const ok = core.validateSettingsInput({ year: 2027, startDate: '2027-12-01', endDate: '2027-12-24', enabled: false }, S);
  assert.equal(ok.enabled, false);
  assert.equal(ok.year, 2027);
});

// ── Scenari di data ──────────────────────────────────────────────────────────

test('30 novembre: campagna nascosta e nessun contenuto esposto', () => {
  const c = cal(rome('2026-11-30', '12:00'));
  assert.equal(c.visible, false);
  const payload = core.publicCalendarPayload({ settings: S, calendar: c, now: rome('2026-11-30', '12:00') });
  assert.equal(payload.visible, false);
  assert.equal(payload.doors, undefined);
  assert.equal(payload.nextChangeAt, '2026-11-30T23:00:00.000Z');       // si accende da sola alla mezzanotte
  assert.ok(!JSON.stringify(payload).includes('Bush'));
});

test('transizione di mezzanotte 30/11 → 1/12 (ora di Roma)', () => {
  const before = cal(new Date('2026-11-30T22:59:59.999Z'));
  const after = cal(new Date('2026-11-30T23:00:00.000Z'));
  assert.equal(before.visible, false);
  assert.equal(after.visible, true);
  assert.equal(stateOf(after, 1), 'available');
});

test('1 dicembre: casella 1 disponibile e oggi, le altre bloccate', () => {
  const c = cal(rome('2026-12-01', '19:47'));
  assert.equal(c.visible, true);
  assert.equal(stateOf(c, 1), 'available');
  assert.equal(c.doors[0].isToday, true);
  for (let d = 2; d <= 24; d++) assert.equal(stateOf(c, d), 'locked', 'casella ' + d);
  const v = c.dayViews.get(1);
  assert.equal(v.valid, true);
  assert.equal(v.product.name, 'BUSH DE NOËL');
  assert.deepEqual(v.pricing.lines, [{ label: 'Lattina', volume: null, original: 6, final: 3 }]);
  assert.equal(v.pricing.percentOff, 50);
  assert.equal(v.image, '/images/noel.png');
});

test('2 dicembre: la casella 1 scade da sola, la 2 è vuota (non si inventa nulla)', () => {
  const c = cal(rome('2026-12-02', '10:00'));
  assert.equal(stateOf(c, 1), 'expired');
  assert.equal(stateOf(c, 2), 'unconfigured');
  assert.equal(c.doors[1].isToday, true);
  assert.equal(c.dayViews.get(1).valid, false);          // consultabile, ma segnata come non più valida
  assert.equal(c.dayViews.has(2), false);
});

test('mezzanotte 1/12 → 2/12: la promozione di default vale fino alle 24:00 esatte', () => {
  const last = cal(new Date('2026-12-01T22:59:59.999Z'));      // 23:59:59.999 a Roma
  const first = cal(new Date('2026-12-01T23:00:00.000Z'));     // 00:00:00 del 2 dicembre
  assert.equal(stateOf(last, 1), 'available');
  assert.equal(stateOf(first, 1), 'expired');
  assert.equal(first.doors[1].isToday, true);
});

test('24 dicembre: ultima casella; 25 dicembre: la campagna sparisce', () => {
  const p24 = bushPromo({ calendar_day: 24, title: 'Ultima sorpresa' });
  const c24 = cal(rome('2026-12-24', '21:00'), [bushPromo(), p24]);
  assert.equal(stateOf(c24, 24), 'available');
  assert.equal(stateOf(c24, 1), 'expired');
  const c25 = cal(rome('2026-12-25', '00:30'), [bushPromo(), p24]);
  assert.equal(c25.visible, false);
  const payload = core.publicCalendarPayload({ settings: S, calendar: c25, now: rome('2026-12-25', '00:30') });
  assert.equal(payload.visible, false);
  assert.equal(payload.nextChangeAt, '2026-12-25T23:00:00.000Z');
});

test('chiusura dopo mezzanotte: la casella 24 resta valida fino alle 02:00 del 25', () => {
  const settings = S;
  const input = { title: 'Ultima', product: { source: 'birre', id: 74 }, discount_type: 'percent', discount_value: 20, start_time: '00:00', end_time: '02:00', end_next_day: true, status: 'published' };
  const f = core.validatePromoInput(input, { settings, day: 24, product: BUSH, publish: true });
  const row = bushPromo({ ...f, calendar_day: 24, id: 'x24' });
  assert.equal(f.expires_at, '2026-12-25T01:00:00.000Z');
  const at0130 = cal(rome('2026-12-25', '01:30'), [row]);
  assert.equal(at0130.visible, true);
  assert.equal(stateOf(at0130, 24), 'available');
  const at0200 = cal(rome('2026-12-25', '02:00'), [row]);
  assert.equal(at0200.visible, false);
});

test('chiusura dopo mezzanotte: a mezzanotte la casella di ieri è ancora valida e quella di oggi si apre', () => {
  const f = core.validatePromoInput({ title: 'Notte', product: { source: 'birre', id: 74 }, end_time: '02:00', end_next_day: true, status: 'published' }, { settings: S, day: 1, product: BUSH, publish: true });
  const row1 = bushPromo(f);
  const row2 = bushPromo({ calendar_day: 2, title: 'Seconda', id: 'x2' });
  const c = cal(rome('2026-12-02', '01:00'), [row1, row2]);
  assert.equal(stateOf(c, 1), 'available');        // ancora valida fino alle 02:00
  assert.equal(stateOf(c, 2), 'available');
  assert.equal(c.doors[1].isToday, true);
  assert.equal(stateOf(cal(rome('2026-12-02', '02:00'), [row1, row2]), 1), 'expired');
});

test('orario di inizio scelto dall\'admin: prima di quell\'ora la casella di oggi resta chiusa', () => {
  const f = core.validatePromoInput({ title: 'Aperitivo', product: { source: 'birre', id: 74 }, start_time: '18:00', status: 'published' }, { settings: S, day: 1, product: BUSH, publish: true });
  const row = bushPromo(f);
  const early = cal(rome('2026-12-01', '17:59'), [row]);
  assert.equal(stateOf(early, 1), 'locked');
  assert.equal(early.doors[0].unlocksAt, rome('2026-12-01', '18:00').toISOString());
  assert.equal(early.dayViews.size, 0);
  assert.equal(stateOf(cal(rome('2026-12-01', '18:00'), [row]), 1), 'available');
});

test('bozze, promozioni disattivate e campagna spenta non arrivano ai clienti', () => {
  const at = rome('2026-12-01', '20:00');
  assert.equal(stateOf(cal(at, [bushPromo({ status: 'draft' })]), 1), 'unconfigured');
  assert.equal(stateOf(cal(at, [bushPromo({ enabled: false })]), 1), 'unconfigured');
  assert.equal(cal(at, [bushPromo()], [BUSH], { ...S, enabled: false }).visible, false);
});

test('contenuti futuri mai esposti: la risposta pubblica contiene solo gli stati', () => {
  const future = bushPromo({ calendar_day: 10, title: 'SEGRETO-DEL-10', description: 'segretissimo', id: 'x10' });
  const at = rome('2026-12-01', '20:00');
  const c = cal(at, [bushPromo(), future]);
  assert.equal(stateOf(c, 10), 'locked');
  assert.equal(c.dayViews.has(10), false);
  const json = JSON.stringify(core.publicCalendarPayload({ settings: S, calendar: c, now: at }));
  assert.ok(!json.includes('SEGRETO-DEL-10') && !json.includes('segretissimo'));
  assert.ok(!json.includes('"title":"La prima'));         // nemmeno il titolo di oggi: si scopre aprendo la casella
});

test('il calendario dipende solo dall\'orario del server: nessuna funzione legge l\'orologio del client', () => {
  // stessa data del server → stesso risultato, qualunque cosa dica il telefono del cliente
  const at = rome('2026-12-01', '12:00');
  assert.deepEqual(cal(at).doors.map(d => d.state), cal(at).doors.map(d => d.state));
  assert.equal(core.computeCalendar.length, 1);           // una sola funzione di input: { settings, promos, products, now }
});

test('prodotto collegato non disponibile o eliminato → «unavailable», mai un\'offerta finta', () => {
  const at = rome('2026-12-01', '20:00');
  const off = core.normalizeBeer({ ...{ id: 74, formato: 'lattina', nome: 'BUSH DE NOËL', birrificio: 'DUBUISSON', gradazione_alcolica: 12, prezzo_unico: 6 }, disponibile: false });
  assert.equal(stateOf(cal(at, [bushPromo()], [off]), 1), 'unavailable');
  assert.equal(stateOf(cal(at, [bushPromo()], []), 1), 'unavailable');
  assert.equal(cal(at, [bushPromo()], [off]).dayViews.size, 1);
});

test('se il prezzo del prodotto cambia, lo sconto segue; il prezzo originale non viene toccato', () => {
  const dearer = core.normalizeBeer({ id: 74, formato: 'lattina', nome: 'BUSH DE NOËL', birrificio: 'DUBUISSON', gradazione_alcolica: 12, prezzo_unico: 7.5, disponibile: true });
  const v = cal(rome('2026-12-01', '20:00'), [bushPromo()], [dearer]).dayViews.get(1);
  assert.deepEqual(v.pricing.lines[0], { label: 'Lattina', volume: null, original: 7.5, final: 3.75 });
});

test('la firma cambia solo quando cambia qualcosa di visibile ai clienti', () => {
  const sig = at => core.calendarSignature(core.publicCalendarPayload({ settings: S, calendar: cal(at), now: at }));
  assert.equal(sig(rome('2026-12-01', '10:00')), sig(rome('2026-12-01', '22:00')));
  assert.notEqual(sig(rome('2026-12-01', '22:00')), sig(rome('2026-12-02', '00:00')));
});

test('nextChangeAt: prossima mezzanotte o fine promozione, mai nel passato', () => {
  const at = rome('2026-12-01', '20:00');
  const c = cal(at);
  assert.equal(c.nextChange.toISOString(), '2026-12-01T23:00:00.000Z');
});

// ── Prezzi ───────────────────────────────────────────────────────────────────

test('Bush 6,00 € al 50% = 3,00 €', () => {
  const p = core.computePricing(BUSH, 'percent', 50);
  assert.equal(p.lines[0].original, 6);
  assert.equal(p.lines[0].final, 3);
});
test('arrotondamento al centesimo e nessun errore di virgola mobile', () => {
  const b = core.normalizeBeer({ id: 1, formato: 'lattina', nome: 'X', birrificio: 'Y', gradazione_alcolica: 5, prezzo_unico: 4.5, disponibile: true });
  assert.equal(core.computePricing(b, 'percent', 33).lines[0].final, 3.02);     // 4,50 × 0,67 = 3,015 → 3,02
  assert.equal(core.computePricing(b, 'percent', 10).lines[0].final, 4.05);
});
test('birre alla spina: sconto su entrambe le misure', () => {
  const spina = core.normalizeBeer({ id: 2, formato: 'spina', nome: 'RAPID', birrificio: 'BREWORT', gradazione_alcolica: 5.3, prezzo_piccola: 3.5, prezzo_media: 5, disponibile: true });
  const p = core.computePricing(spina, 'percent', 20);
  assert.deepEqual(p.lines.map(l => [l.label, l.original, l.final]), [['Piccola', 3.5, 2.8], ['Media', 5, 4]]);
  assert.match(core.computePricing(spina, 'fixed_price', 2).error, /percentuale/);
});
test('prezzo fisso: deve essere inferiore al prezzo normale e mai negativo', () => {
  assert.equal(core.computePricing(BUSH, 'fixed_price', 4).lines[0].final, 4);
  assert.match(core.computePricing(BUSH, 'fixed_price', 6).error, /inferiore/);
  assert.match(core.computePricing(BUSH, 'fixed_price', 9).error, /inferiore/);
  assert.match(core.computePricing(BUSH, 'fixed_price', -1).error, /negativo/);
  assert.equal(core.computePricing(BUSH, 'fixed_price', 0).lines[0].final, 0);
});
test('percentuali fuori intervallo rifiutate', () => {
  for (const v of [0, -5, 91, 100, 150, NaN]) assert.ok(core.computePricing(BUSH, 'percent', v).error, String(v));
});
test('vini (prezzi calice/bottiglia nella descrizione) non accettano sconti automatici', () => {
  const vino = core.normalizeMenuItem({ id: 9, name: 'Lambrusco', description: 'Bottiglia €20 - Calice €5 | rosso', price: 5, macro_category: 'Drink', sub_category: 'Vini', available: true });
  assert.match(core.computePricing(vino, 'percent', 10).error, /più prezzi/);
  assert.equal(vino.alcoholic, true);
});
test('alcol riconosciuto da birre e menu', () => {
  assert.equal(BUSH.alcoholic, true);
  const zero = core.normalizeBeer({ id: 63, formato: 'lattina', nome: 'X', birrificio: 'Y', gradazione_alcolica: 0, analcolico: true, prezzo_unico: 6, disponibile: true });
  assert.equal(zero.alcoholic, false);
  const coca = core.normalizeMenuItem({ id: 1, name: 'Coca', price: 3, macro_category: 'Drink', sub_category: 'Bibite', available: true });
  assert.equal(coca.alcoholic, false);
  const burger = core.normalizeMenuItem({ id: 2, name: 'Smash', price: 9, macro_category: 'Cucina', sub_category: 'Hamburger', available: true });
  assert.equal(burger.alcoholic, false);
});

// ── Validazione e sicurezza dei dati ─────────────────────────────────────────

const base = { title: 'Titolo', product: { source: 'birre', id: 74 }, discount_type: 'percent', discount_value: 50 };
const v = (input, opts = {}) => core.validatePromoInput({ ...base, ...input }, { settings: S, day: 5, product: BUSH, publish: false, ...opts });

test('input valido → riga del database con prodotto, sconto e alcol', () => {
  const r = v({ status: 'published' });
  assert.equal(r.beer_id, 74);
  assert.equal(r.menu_item_id, null);
  assert.equal(r.discount_value, 50);
  assert.equal(r.is_alcohol, true);          // forzato dal prodotto: l'admin non può dimenticarsene
  assert.equal(r.starts_at, null);
});
test('HTML e script nei testi vengono tolti', () => {
  const r = v({ title: '<script>alert(1)</script>Ciao <b>a</b>', description: '<img src=x onerror=alert(1)>testo' });
  assert.equal(r.title, 'alert(1)Ciao a');
  assert.equal(r.description, 'testo');
  assert.ok(!/[<>]/.test(r.title + r.description));
});
test('lunghezze massime', () => {
  assert.throws(() => v({ title: 'x'.repeat(81) }), /massimo 80/);
  assert.throws(() => v({ description: 'x'.repeat(401) }), /massimo 400/);
  assert.throws(() => v({ terms: 'x'.repeat(601) }), /massimo 600/);
});
test('URL immagine: solo /images/... o https', () => {
  assert.equal(v({ image_url: '/images/noel.png' }).custom_image_url, '/images/noel.png');
  assert.equal(v({ image_url: 'images/noel.png' }).custom_image_url, '/images/noel.png');
  assert.equal(v({ image_url: 'https://example.com/a.jpg' }).custom_image_url, 'https://example.com/a.jpg');
  for (const bad of ['javascript:alert(1)', 'data:text/html;base64,AAA', 'http://example.com/a.jpg', '//evil.com/a.png', '/images/../../etc/passwd', 'https://x.com/a b.png', '/images/a"onerror=1']) {
    assert.throws(() => v({ image_url: bad }), /immagine|Percorso/i, bad);
  }
});
test('sconti non validi rifiutati dal server (prezzo non manipolabile dal client)', () => {
  assert.throws(() => v({ discount_value: 0 }), /percentuale/);
  assert.throws(() => v({ discount_value: 100 }), /percentuale/);
  assert.throws(() => v({ discount_value: -10 }), /percentuale/);
  assert.throws(() => v({ discount_type: 'fixed_price', discount_value: 99 }), /inferiore/);
  assert.throws(() => v({ discount_type: 'fixed_price', discount_value: -1 }), /negativo/);
  assert.throws(() => v({ discount_type: 'gratis' }), /non valido/);
  assert.throws(() => v({ discount_value: 'abc' }), /non valido/);
  assert.throws(() => v({ discount_value: '' }), /valore dello sconto/i);
});
test('sconto senza prodotto rifiutato; promozione personalizzata ammessa', () => {
  assert.throws(() => core.validatePromoInput({ title: 'X', discount_type: 'percent', discount_value: 10 }, { settings: S, day: 3, product: null }), /scegliere un prodotto/);
  const r = core.validatePromoInput({ title: 'Brindisi di Natale', description: 'Un brindisi offerto dalla casa.', status: 'published' }, { settings: S, day: 3, product: null, publish: true });
  assert.equal(r.beer_id, null);
  assert.equal(r.discount_type, 'none');
  assert.equal(r.discount_value, null);
});
test('pubblicazione: servono titolo, e descrizione se non c\'è un prodotto', () => {
  assert.throws(() => v({ title: '', status: 'published' }), /titolo/i);
  assert.doesNotThrow(() => v({ title: '' }));                                // la bozza può essere incompleta
  assert.throws(() => core.validatePromoInput({ title: 'X', status: 'published' }, { settings: S, day: 3, product: null }), /descrizione/);
});
test('prodotto non disponibile non si può pubblicare; prodotto inesistente rifiutato', () => {
  const off = { ...BUSH, available: false };
  assert.throws(() => v({ status: 'published' }, { product: off }), /non è disponibile/);
  assert.throws(() => v({}, { product: null }), /non esiste più/);
  assert.throws(() => v({ product: { source: 'altro', id: 1 } }), /Origine/);
  assert.throws(() => v({ product: { source: 'birre', id: -3 } }), /Prodotto non valido/);
});
test('orari: fine dopo inizio, massimo fino alle 12:00 del giorno dopo', () => {
  assert.throws(() => v({ start_time: '20:00', end_time: '19:00' }), /successivo/);
  assert.throws(() => v({ start_time: '10:00', end_time: '13:00', end_next_day: true }), /12:00/);
  assert.throws(() => v({ start_time: '25:00' }), /non valido/);
  const r = v({ start_time: '19:00', end_time: '03:00', end_next_day: true });
  assert.equal(r.starts_at, '2026-12-05T18:00:00.000Z');
  assert.equal(r.expires_at, '2026-12-06T02:00:00.000Z');
});

// ── Orari del pub: apertura 17:30, chiusura 01:00 (venerdì e sabato 03:00) ──────────────────────────
const PUB = core.normalizeSettings({ default_start_time: '17:30', default_closing_time: '01:00', weekday_closing: { fri: '03:00', sat: '03:00' } });
const promoDay = (day, over = {}) => bushPromo({ id: 'p' + day, calendar_day: day, ...over });
const allDays = [1, 2, 3, 4, 5, 6, 7].map(d => promoDay(d));
const availableDays = c => c.doors.filter(d => d.state === 'available').map(d => d.day);

test('pub: a mezzanotte e mezzo c\'è UNA sola offerta (quella di ieri, fino all\'1:00), non due', () => {
  const c = cal(rome('2026-12-02', '00:30'), allDays, [BUSH], PUB);
  assert.deepEqual(availableDays(c), [1]);                          // martedì 1 → valida fino all'1:00 di mercoledì
  assert.equal(stateOf(c, 2), 'locked');                            // la casella 2 si apre solo alle 17:30
  assert.equal(c.doors.find(d => d.day === 2).unlocksAt, rome('2026-12-02', '17:30').toISOString());
});
test('pub: dall\'1:00 alle 17:30 non c\'è nessuna offerta aperta', () => {
  for (const hm of ['01:00', '03:00', '12:00', '17:29']) assert.deepEqual(availableDays(cal(rome('2026-12-02', hm), allDays, [BUSH], PUB)), [], hm);
  assert.deepEqual(availableDays(cal(rome('2026-12-02', '17:30'), allDays, [BUSH], PUB)), [2]);
});
test('pub: venerdì e sabato la sorpresa vale fino alle 03:00 del giorno dopo', () => {
  assert.deepEqual(availableDays(cal(rome('2026-12-05', '02:59'), allDays, [BUSH], PUB)), [4]);   // venerdì 4 → fino alle 03:00 di sabato
  assert.deepEqual(availableDays(cal(rome('2026-12-05', '03:00'), allDays, [BUSH], PUB)), []);
  assert.deepEqual(availableDays(cal(rome('2026-12-06', '02:59'), allDays, [BUSH], PUB)), [5]);   // sabato 5 → fino alle 03:00 di domenica
  assert.deepEqual(availableDays(cal(rome('2026-12-07', '01:00'), allDays, [BUSH], PUB)), []);    // domenica 6 chiude all'1:00
  assert.deepEqual(availableDays(cal(rome('2026-12-07', '00:59'), allDays, [BUSH], PUB)), [6]);
});
test('pub: le impostazioni per giorno non rompono i default e un orario della singola casella ha la precedenza', () => {
  assert.deepEqual(core.normalizeSettings(null).weekdayClosing, {});
  const over = promoDay(2, { starts_at: rome('2026-12-02', '12:00').toISOString(), expires_at: rome('2026-12-02', '15:00').toISOString() });
  assert.deepEqual(availableDays(cal(rome('2026-12-02', '13:00'), [over], [BUSH], PUB)), [2]);
  assert.deepEqual(availableDays(cal(rome('2026-12-02', '17:45'), [over], [BUSH], PUB)), []);
});
test('pub: validazione degli orari per giorno', () => {
  const ok = core.validateSettingsInput({ weekdayClosing: { fri: '03:00', sat: '', mon: '01:00', pippo: '99:99' } }, S);
  assert.deepEqual(ok.weekdayClosing, { mon: '01:00', fri: '03:00' });
  assert.throws(() => core.validateSettingsInput({ weekdayClosing: { fri: '25:00' } }, S), /non valido/);
  assert.throws(() => core.validateSettingsInput({ weekdayClosing: 'x' }, S), /non validi/);
  assert.equal(core.weekdayKeyOf('2026-12-01'), 'tue');
  assert.equal(core.weekdayKeyOf('2026-12-04'), 'fri');
});
