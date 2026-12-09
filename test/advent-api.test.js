'use strict';
// Test end-to-end delle API del Calendario: vero advent.js + vero supabase-js + mini PostgREST + Socket.IO reale.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioClient } = require('socket.io-client');
const { startApp, ADMIN_PW } = require('./helpers/harness');

const DEC1_EVENING = '2026-12-01T19:47:00+01:00';
const wait = ms => new Promise(r => setTimeout(r, ms));

function listen(sock, event) {
  const got = [];
  sock.on(event, d => got.push(d));
  return got;
}
async function until(fn, ms = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await wait(15); }
  throw new Error('timeout in attesa di: ' + fn);
}

const goodPromo = (over = {}) => ({
  title: 'Seconda sorpresa', description: 'Una birra da scoprire.', product: { source: 'birre', id: 2 },
  discount_type: 'percent', discount_value: 25, terms: 'Valida solo oggi.', status: 'published', ...over,
});

// ── API pubbliche ────────────────────────────────────────────────────────────

test('API pubblica: 1 dicembre sera', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const r = await app.call('GET', '/api/advent/calendar');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const d = r.body.data;
  assert.equal(d.visible, true);
  assert.equal(d.timezone, 'Europe/Rome');
  assert.equal(d.todayDay, 1);
  assert.equal(d.doors.length, 24);
  assert.equal(d.doors[0].state, 'available');
  assert.ok(d.doors.slice(1).every(x => x.state === 'locked'));
  assert.equal(d.nextChangeAt, '2026-12-01T23:00:00.000Z');
  assert.ok(!JSON.stringify(d).includes('Bush'), 'il calendario non espone contenuti');

  const day = (await app.call('GET', '/api/advent/day/1')).body.data;
  assert.equal(day.state, 'available');
  assert.equal(day.promo.title, 'La prima sorpresa del Blackout.');
  assert.equal(day.promo.product.name, 'BUSH DE NOËL');
  assert.equal(day.promo.product.image, '/images/noel.png');
  assert.deepEqual(day.promo.pricing.lines, [{ label: 'Lattina', volume: null, original: 6, final: 3 }]);
  assert.equal(day.promo.alcohol, true);
  assert.equal(day.promo.valid, true);
  assert.equal(day.promo.validUntil, '2026-12-01T23:00:00.000Z');

  const today = (await app.call('GET', '/api/advent/today')).body.data;
  assert.equal(today.day, 1);
  assert.equal(today.promo.rev, day.promo.rev);
});

test('API pubblica: caselle future non rivelano nulla e parametri di data del client sono ignorati', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  for (const day of [2, 10, 24]) {
    const d = (await app.call('GET', '/api/advent/day/' + day)).body.data;
    assert.equal(d.state, 'locked'); assert.equal(d.promo, null);
  }
  // il cliente prova a "viaggiare nel tempo" con query string e header: nessun effetto
  const trick = await app.call('GET', '/api/advent/calendar?at=2026-12-10T10:00&date=2026-12-24&now=2030-01-01', undefined, { headers: { Date: 'Fri, 10 Dec 2027 10:00:00 GMT', 'X-Client-Time': '2026-12-24T10:00:00Z' } });
  assert.equal(trick.body.data.todayDay, 1);
  assert.equal(trick.body.data.doors[9].state, 'locked');
  assert.equal((await app.call('GET', '/api/advent/day/10?at=2026-12-24')).body.data.promo, null);
  for (const bad of ['0', '25', 'abc', '-1', '1e1', '%20']) assert.equal((await app.call('GET', '/api/advent/day/' + bad)).status, 400, bad);
});

test('scenari di data sul server: 30/11, 2/12, 24/12, 25/12', async t => {
  const app = await startApp({ now: '2026-11-30T12:00:00+01:00' }); t.after(() => app.close());
  let c = (await app.call('GET', '/api/advent/calendar')).body.data;
  assert.equal(c.visible, false); assert.equal(c.doors, undefined);
  assert.equal(c.nextChangeAt, '2026-11-30T23:00:00.000Z');
  assert.deepEqual((await app.call('GET', '/api/advent/day/1')).body.data, { state: 'closed', day: 1, promo: null });

  app.setNow('2026-12-02T00:00:00+01:00');
  c = (await app.call('GET', '/api/advent/calendar')).body.data;
  assert.equal(c.todayDay, 2);
  assert.equal(c.doors[0].state, 'expired'); assert.equal(c.doors[1].state, 'unconfigured');
  const old = (await app.call('GET', '/api/advent/day/1')).body.data;
  assert.equal(old.state, 'expired'); assert.equal(old.promo.valid, false);       // storico, ma segnato come scaduto
  assert.equal((await app.call('GET', '/api/advent/day/2')).body.data.promo, null);

  app.setNow('2026-12-24T22:00:00+01:00');
  c = (await app.call('GET', '/api/advent/calendar')).body.data;
  assert.equal(c.todayDay, 24); assert.equal(c.doors[23].state, 'unconfigured');

  app.setNow('2026-12-25T00:00:00+01:00');
  c = (await app.call('GET', '/api/advent/calendar')).body.data;
  assert.equal(c.visible, false);
});

test('prodotto non disponibile: la casella risulta «non disponibile», nessuna offerta finta', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  app.mock.tables.birre.find(b => b.id === 74).disponibile = false;
  app.advent.invalidate();
  assert.equal((await app.call('GET', '/api/advent/calendar')).body.data.doors[0].state, 'unavailable');
  const d = (await app.call('GET', '/api/advent/day/1')).body.data;
  assert.equal(d.state, 'unavailable'); assert.equal(d.promo, null);
});

// ── Sicurezza admin ──────────────────────────────────────────────────────────

test('richieste admin senza password o con password sbagliata: 401 e nessuna modifica', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const before = JSON.stringify(app.mock.tables.advent_calendar_promotions) + JSON.stringify(app.mock.tables.advent_calendar_settings);
  const routes = [
    ['GET', '/api/admin/advent'], ['GET', '/api/admin/advent/products'],
    ['PUT', '/api/admin/advent/settings', { enabled: false }],
    ['PUT', '/api/admin/advent/promotions/5', goodPromo()],
    ['POST', '/api/admin/advent/promotions/1/publish', { published: false }],
    ['POST', '/api/admin/advent/promotions/1/enabled', { enabled: false }],
    ['DELETE', '/api/admin/advent/promotions/1'],
    ['POST', '/api/admin/advent/preview', { at: '2026-12-10T10:00' }],
  ];
  for (const [m, p, b] of routes) {
    assert.equal((await app.call(m, p, b)).status, 401, `${m} ${p} senza password`);
    assert.equal((await app.call(m, p, b, { headers: { 'X-Admin-Password': 'sbagliata' } })).status, 401, `${m} ${p} password errata`);
  }
  const after = JSON.stringify(app.mock.tables.advent_calendar_promotions) + JSON.stringify(app.mock.tables.advent_calendar_settings);
  assert.equal(after, before);
});

test('l\'admin non fa trapelare niente di non pubblico: bozze e future restano fuori dalle risposte pubbliche', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  assert.equal((await app.call('PUT', '/api/admin/advent/promotions/5', goodPromo({ title: 'BOZZA-SEGRETA', status: 'draft' }), { admin: true })).status, 200);
  assert.equal((await app.call('PUT', '/api/admin/advent/promotions/6', goodPromo({ title: 'FUTURA-SEGRETA' }), { admin: true })).status, 200);
  const pub = JSON.stringify([
    (await app.call('GET', '/api/advent/calendar')).body, (await app.call('GET', '/api/advent/today')).body,
    ...(await Promise.all([1, 2, 5, 6, 7].map(d => app.call('GET', '/api/advent/day/' + d)))).map(r => r.body),
  ]);
  assert.ok(!pub.includes('SEGRETA'), 'nessun contenuto di bozze o giorni futuri nelle API pubbliche');
  // 5 dicembre: la bozza continua a non esserci, la 6 è ancora futura
  app.setNow('2026-12-05T20:00:00+01:00');
  assert.equal((await app.call('GET', '/api/advent/day/5')).body.data.promo, null);
  // 6 dicembre: la casella 6 si apre da sola, senza nessuna modifica al codice
  app.setNow('2026-12-06T20:00:00+01:00');
  const six = (await app.call('GET', '/api/advent/day/6')).body.data;
  assert.equal(six.state, 'available'); assert.equal(six.promo.title, 'FUTURA-SEGRETA');
});

test('prezzi non manipolabili: il client non può imporre il prezzo e i valori assurdi sono rifiutati', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const put = (b, day = 3) => app.call('PUT', '/api/admin/advent/promotions/' + day, b, { admin: true });
  const attempt = await put(goodPromo({ price: 0.01, final_price: 0, original_price: 99, discount_value: 25 }));
  assert.equal(attempt.status, 200);
  const stored = app.mock.tables.advent_calendar_promotions.find(p => p.calendar_day === 3);
  assert.equal(stored.discount_value, 25);
  assert.equal('price' in stored || 'final_price' in stored || 'original_price' in stored, false);
  app.setNow('2026-12-03T12:00:00+01:00');
  assert.deepEqual((await app.call('GET', '/api/advent/day/3')).body.data.promo.pricing.lines.map(l => [l.original, l.final]), [[3.5, 2.63], [5, 3.75]]);
  for (const bad of [{ discount_value: -5 }, { discount_value: 0 }, { discount_value: 100 }, { discount_value: 'gratis' }, { discount_type: 'fixed_price', discount_value: 1 }, { product: null }]) {
    const r = await put(goodPromo(bad), 4);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(app.mock.tables.advent_calendar_promotions.some(p => p.calendar_day === 4), false);
});

test('XSS: HTML nei testi viene rimosso, immagini pericolose rifiutate', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const put = b => app.call('PUT', '/api/admin/advent/promotions/7', b, { admin: true });
  assert.equal((await put(goodPromo({ title: '<img src=x onerror=alert(1)>Titolo', description: '<script>alert(1)</script>ok' }))).status, 200);
  const row = app.mock.tables.advent_calendar_promotions.find(p => p.calendar_day === 7);
  assert.ok(!/[<>]/.test(JSON.stringify(row)));
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'http://evil.example/x.png', '/images/../../etc/passwd'])
    assert.equal((await put(goodPromo({ image_url: bad }))).status, 400, bad);
  // JSON malformato → 4xx gestito, il server resta in piedi
  const res = await fetch(app.base + '/api/admin/advent/promotions/7', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Admin-Password': ADMIN_PW }, body: '{rotto' });
  assert.ok(res.status >= 400 && res.status < 500);
  assert.equal((await app.call('GET', '/api/advent/calendar')).status, 200);
});

// ── Gestione admin ───────────────────────────────────────────────────────────

test('admin: panoramica con i 24 giorni, stati e avvisi', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  await app.call('PUT', '/api/admin/advent/promotions/3', goodPromo({ status: 'draft' }), { admin: true });
  await app.call('PUT', '/api/admin/advent/promotions/4', goodPromo({ status: 'published' }), { admin: true });
  await app.call('POST', '/api/admin/advent/promotions/4/enabled', { enabled: false }, { admin: true });
  await app.call('PUT', '/api/admin/advent/promotions/5', goodPromo(), { admin: true });
  const o = (await app.call('GET', '/api/admin/advent', undefined, { admin: true })).body.data;
  assert.equal(o.ready, true); assert.equal(o.days.length, 24);
  const st = n => o.days[n - 1].status;
  assert.equal(st(1), 'live'); assert.equal(st(2), 'missing'); assert.equal(st(3), 'draft');
  assert.equal(st(4), 'disabled'); assert.equal(st(5), 'scheduled'); assert.equal(st(24), 'missing');
  assert.equal(o.days[0].pricing.lines[0].final, 3);
  assert.equal(o.days[0].promo.start_time, null);                       // orari di default della campagna
  assert.equal(o.days[0].promo.effective.expiresAt, '2026-12-01T23:00:00.000Z');
  // il prodotto sparisce dal menu → avviso nell'admin
  app.mock.tables.birre = app.mock.tables.birre.filter(b => b.id !== 2);
  const o2 = (await app.call('GET', '/api/admin/advent', undefined, { admin: true })).body.data;
  assert.match(o2.days[4].warnings.join(' '), /non esiste più/);
});

test('admin: modifica di una promozione attiva → clienti aggiornati subito, anche su più dispositivi', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const mk = () => new Promise((resolve, reject) => {
    const s = ioClient(app.base, { transports: ['websocket'], reconnection: false });
    s.on('connect', () => resolve(s)); s.on('connect_error', reject);
    s.pushes = listen(s, 'advent_aggiornato'); s.adminSignals = listen(s, 'admin_advent_changed');
  });
  const phone1 = await mk(), phone2 = await mk();
  t.after(() => { phone1.close(); phone2.close(); });
  await until(() => phone1.pushes.length && phone2.pushes.length);            // stato iniziale al collegamento
  assert.equal(phone1.pushes[0].doors[0].state, 'available');
  const revBefore = (await app.call('GET', '/api/advent/day/1')).body.data.promo.rev;

  const edit = goodPromo({ title: 'La prima sorpresa del Blackout.', description: 'Oggi la Bush è scontata.', product: { source: 'birre', id: 74 }, discount_value: 20 });
  assert.equal((await app.call('PUT', '/api/admin/advent/promotions/1', edit, { admin: true })).status, 200);
  await until(() => phone1.pushes.length >= 2 && phone2.pushes.length >= 2);
  assert.equal(phone1.pushes.at(-1).doors[0].rev !== revBefore, true, 'la revisione cambia: i client riscaricano il contenuto');
  assert.equal(phone2.adminSignals.length >= 1, true);
  assert.equal(JSON.stringify(phone2.adminSignals), JSON.stringify(phone2.adminSignals.map(() => undefined)), 'il segnale admin non porta dati');
  const now = (await app.call('GET', '/api/advent/day/1')).body.data.promo;
  assert.equal(now.pricing.lines[0].final, 4.8);
  assert.equal(now.pricing.percentOff, 20);

  // interruttore di emergenza: i menu aperti nascondono subito il calendario
  assert.equal((await app.call('PUT', '/api/admin/advent/settings', { enabled: false }, { admin: true })).status, 200);
  await until(() => phone1.pushes.at(-1).visible === false && phone2.pushes.at(-1).visible === false);
  assert.equal((await app.call('GET', '/api/advent/calendar')).body.data.visible, false);
  assert.equal((await app.call('GET', '/api/advent/day/1')).body.data.state, 'closed');
  assert.equal((await app.call('PUT', '/api/admin/advent/settings', { enabled: true }, { admin: true })).status, 200);
  await until(() => phone1.pushes.at(-1).visible === true);
});

test('real-time: al cambio di giorno (mezzanotte) i menu aperti ricevono il nuovo stato senza ricaricare', async t => {
  const app = await startApp({ now: '2026-12-01T23:59:30+01:00' }); t.after(() => app.close());
  const s = ioClient(app.base, { transports: ['websocket'], reconnection: false });
  t.after(() => s.close());
  const pushes = listen(s, 'advent_aggiornato');
  await until(() => pushes.length);
  assert.equal(pushes[0].todayDay, 1);
  app.setNow('2026-12-02T00:00:01+01:00');
  await app.advent.broadcastIfChanged(0);          // è quello che fa il timer del server ogni pochi secondi
  await until(() => pushes.length >= 2);
  assert.equal(pushes.at(-1).todayDay, 2);
  assert.equal(pushes.at(-1).doors[0].state, 'expired');
  await app.advent.broadcastIfChanged(0);          // nessun cambiamento → nessun push inutile
  await wait(100);
  assert.equal(pushes.length, 2);
});

test('admin: bozza, pubblica, disattiva, sposta e svuota', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const A = (m, p, b) => app.call(m, p, b, { admin: true });
  assert.equal((await A('PUT', '/api/admin/advent/promotions/8', goodPromo({ status: 'draft' }))).status, 200);
  assert.equal((await A('POST', '/api/admin/advent/promotions/8/publish', { published: true })).status, 200);
  assert.equal(app.mock.tables.advent_calendar_promotions.find(p => p.calendar_day === 8).status, 'published');
  assert.equal((await A('POST', '/api/admin/advent/promotions/8/publish', { published: false })).status, 200);
  assert.equal(app.mock.tables.advent_calendar_promotions.find(p => p.calendar_day === 8).status, 'draft');
  assert.equal((await A('POST', '/api/admin/advent/promotions/9/publish', { published: true })).status, 404);

  // spostamento in un altro giorno, con conflitto
  await A('PUT', '/api/admin/advent/promotions/9', goodPromo({ title: 'Nove' }));
  const clash = await A('PUT', '/api/admin/advent/promotions/9', { ...goodPromo({ title: 'Nove' }), target_day: 8 });
  assert.equal(clash.status, 409);
  const moved = await A('PUT', '/api/admin/advent/promotions/9', { ...goodPromo({ title: 'Nove' }), target_day: 12 });
  assert.equal(moved.status, 200);
  assert.equal(app.mock.tables.advent_calendar_promotions.some(p => p.calendar_day === 9), false);
  assert.equal(app.mock.tables.advent_calendar_promotions.some(p => p.calendar_day === 12 && p.title === 'Nove'), true);

  assert.equal((await A('DELETE', '/api/admin/advent/promotions/12')).status, 200);
  assert.equal((await A('DELETE', '/api/admin/advent/promotions/12')).status, 404);
  assert.equal((await A('PUT', '/api/admin/advent/promotions/30', goodPromo())).status, 400);
});

test('admin: orario di chiusura dopo mezzanotte comunicato ai clienti', async t => {
  const app = await startApp({ now: '2026-12-05T21:00:00+01:00' }); t.after(() => app.close());
  const r = await app.call('PUT', '/api/admin/advent/promotions/5', goodPromo({ start_time: '18:00', end_time: '02:00', end_next_day: true }), { admin: true });
  assert.equal(r.status, 200);
  const d = (await app.call('GET', '/api/advent/day/5')).body.data;
  assert.equal(d.promo.validFrom, '2026-12-05T17:00:00.000Z');
  assert.equal(d.promo.validUntil, '2026-12-06T01:00:00.000Z');
  app.setNow('2026-12-06T01:30:00+01:00');
  assert.equal((await app.call('GET', '/api/advent/day/5')).body.data.state, 'available');   // il pub è ancora aperto
  app.setNow('2026-12-06T02:00:00+01:00');
  assert.equal((await app.call('GET', '/api/advent/day/5')).body.data.state, 'expired');
  const o = (await app.call('GET', '/api/admin/advent', undefined, { admin: true })).body.data;
  assert.deepEqual([o.days[4].promo.start_time, o.days[4].promo.end_time, o.days[4].promo.end_next_day], ['18:00', '02:00', true]);
});

test('admin: impostazioni campagna', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const A = b => app.call('PUT', '/api/admin/advent/settings', b, { admin: true });
  assert.equal((await A({ timezone: 'Marte/Olimpo' })).status, 400);
  assert.equal((await A({ endDate: '2027-02-01' })).status, 400);
  assert.equal((await A({ title: '<b>Natale</b> al Blackout' })).status, 200);
  assert.equal((await app.call('GET', '/api/advent/calendar')).body.data.title, 'Natale al Blackout');
  const r = await A({ defaultClosingTime: '03:00', defaultClosingNextDay: true });
  assert.equal(r.status, 200);
  assert.equal((await app.call('GET', '/api/advent/day/1')).body.data.promo.validUntil, '2026-12-02T02:00:00.000Z');
});

test('admin: orari del pub (17:30 → 01:00, venerdì e sabato 03:00) — la Bush di martedì dura fino all\'1:00 e non si sovrappone alla casella 2', async t => {
  const app = await startApp({ now: new Date('2026-12-01T22:40:00Z') }); t.after(() => app.close());   // 23:40 di Roma
  const A = b => app.call('PUT', '/api/admin/advent/settings', b, { admin: true });
  assert.equal((await A({ weekdayClosing: { fri: '25:00' } })).status, 400);
  const r = await A({ defaultStartTime: '17:30', defaultClosingTime: '01:00', weekdayClosing: { fri: '03:00', sat: '03:00' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.settings.weekdayClosing, { fri: '03:00', sat: '03:00' });
  assert.equal((await app.call('GET', '/api/advent/day/1')).body.data.promo.validUntil, '2026-12-02T00:00:00.000Z');   // 01:00 di Roma
  app.setNow(new Date('2026-12-01T23:30:00Z'));                                                                          // 00:30 di Roma
  const cal = (await app.call('GET', '/api/advent/calendar')).body.data;
  assert.deepEqual(cal.doors.filter(d => d.state === 'available').map(d => d.day), [1]);
  assert.equal(cal.doors[1].state, 'unconfigured');                                                                     // la 2 non è ancora pubblicata: nessuna offerta inventata
  assert.equal((await app.call('GET', '/api/admin/advent', undefined, { admin: true })).body.data.settings.weekdayClosing.fri, '03:00');
});

test('admin: elenco prodotti selezionabili (birre + menu) con prezzi, e anteprima per qualunque data', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  const prods = (await app.call('GET', '/api/admin/advent/products', undefined, { admin: true })).body.data;
  const bush = prods.filter(p => /bush/i.test(p.name));
  assert.equal(bush.length, 1);
  assert.deepEqual([bush[0].source, bush[0].id, bush[0].lines[0].price, bush[0].alcoholic], ['birre', 74, 6, true]);
  assert.equal(prods.find(p => p.name === 'CA**O GUARDI').alcoholic, false);
  assert.ok(prods.some(p => p.source === 'menu' && p.name === 'NEGRONI'));

  await app.call('PUT', '/api/admin/advent/promotions/10', goodPromo({ title: 'Anteprima segreta', status: 'draft' }), { admin: true });
  // anteprima senza bozze: il 10 dicembre la casella non c'è; con bozze sì
  const p1 = (await app.call('POST', '/api/admin/advent/preview', { at: '2026-12-10T20:00' }, { admin: true })).body.data;
  assert.equal(p1.calendar.todayDay, 10); assert.equal(p1.calendar.doors[9].state, 'unconfigured'); assert.equal(p1.days[10], undefined);
  const p2 = (await app.call('POST', '/api/admin/advent/preview', { at: '2026-12-10T20:00', includeDrafts: true }, { admin: true })).body.data;
  assert.equal(p2.calendar.doors[9].state, 'available'); assert.equal(p2.days[10].title, 'Anteprima segreta');
  // anteprima di una promozione non ancora salvata
  const p3 = (await app.call('POST', '/api/admin/advent/preview', { at: '2026-12-15T12:00', promo: { ...goodPromo({ title: 'Non salvata' }), day: 15 } }, { admin: true })).body.data;
  assert.equal(p3.days[15].title, 'Non salvata');
  assert.equal(app.mock.tables.advent_calendar_promotions.some(p => p.title === 'Non salvata'), false);
  assert.equal((await app.call('POST', '/api/admin/advent/preview', { at: 'ieri' }, { admin: true })).status, 400);
  // l'anteprima funziona anche con la campagna spenta (serve proprio a prepararla)
  await app.call('PUT', '/api/admin/advent/settings', { enabled: false }, { admin: true });
  assert.equal((await app.call('POST', '/api/admin/advent/preview', { at: '2026-12-01T12:00' }, { admin: true })).body.data.calendar.visible, true);
});

// ── Database lento o assente ─────────────────────────────────────────────────

test('tabelle non ancora create: il calendario resta nascosto, nessun errore, admin spiega cosa fare', async t => {
  const app = await startApp({ now: DEC1_EVENING, withSeed: 'no-tables' }); t.after(() => app.close());
  const r = await app.call('GET', '/api/advent/calendar');
  assert.equal(r.status, 200); assert.equal(r.body.data.visible, false);
  assert.deepEqual((await app.call('GET', '/api/advent/day/1')).body.data, { state: 'closed', day: 1, promo: null });
  assert.equal((await app.call('GET', '/api/admin/advent', undefined, { admin: true })).body.data.ready, false);
  const save = await app.call('PUT', '/api/admin/advent/promotions/2', goodPromo(), { admin: true });
  assert.equal(save.status, 409); assert.match(save.body.message, /advent_calendar\.sql/);
});

test('database lento: tante richieste insieme fanno una sola lettura; database giù: errore pulito, server vivo', async t => {
  const app = await startApp({ now: DEC1_EVENING }); t.after(() => app.close());
  app.advent.invalidate();
  app.mock.delay = 250;
  const before = app.mock.log.filter(l => l.table === 'advent_calendar_settings').length;
  const t0 = Date.now();
  const rs = await Promise.all(Array.from({ length: 20 }, () => app.call('GET', '/api/advent/calendar')));
  assert.ok(rs.every(r => r.status === 200));
  assert.equal(app.mock.log.filter(l => l.table === 'advent_calendar_settings').length - before, 1, 'una sola query verso il database');
  assert.ok(Date.now() - t0 < 3000);
  app.mock.delay = 0;

  // database irraggiungibile: dentro i 10 secondi si usa la cache, dopo errore 503 senza dettagli interni
  await app.mock.close();
  assert.equal((await app.call('GET', '/api/advent/calendar')).status, 200);
  app.advent.invalidate();
  const down = await app.call('GET', '/api/advent/calendar');
  assert.equal(down.status, 503);
  assert.ok(!/ECONN|fetch|127\.0\.0\.1/.test(JSON.stringify(down.body)));
  assert.equal((await app.call('GET', '/api/advent/day/1')).status, 503);
});
