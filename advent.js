// BLACKOUT CHRISTMAS — Calendario dell'Avvento: API pubbliche, API admin, sincronizzazione in tempo reale.
// Montato dal server unico come birre.js. Qualunque errore qui dentro NON deve mai fermare il menu.
const core = require('./advent-core');

const T_PROMO = 'advent_calendar_promotions';
const T_SETTINGS = 'advent_calendar_settings';

module.exports = function setupAdvent({
  app, io, supabase, supabaseBirre, requireAdmin, logger,
  now = () => new Date(),   // iniettabile nei test: in produzione è sempre l'orologio del server
  tickMs = 20000,
}) {
  const birreDb = supabaseBirre || supabase;
  const PUBLIC_MAX_AGE = 10 * 1000;   // letture dei clienti: dati al massimo di 10 secondi fa
  const TICK_MAX_AGE = 60 * 1000;

  // ===========================================================================
  // SNAPSHOT: impostazioni + promozioni + prodotti collegati, in memoria per pochi secondi
  // ===========================================================================

  let snapshot = null;
  let loading = null;
  let lastSignature = null;

  const isMissingTable = e => !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST204'
    || /does not exist|schema cache|Could not find the table/i.test(e.message || ''));

  async function loadSnapshot() {
    const { data: srow, error: e1 } = await supabase.from(T_SETTINGS).select('*').eq('id', 1).maybeSingle();
    if (e1) {
      if (isMissingTable(e1)) return { ok: false, missingTables: true, loadedAt: Date.now() };
      throw new Error(e1.message);
    }
    const settings = core.normalizeSettings(srow);
    const { data: rows, error: e2 } = await supabase.from(T_PROMO).select('*').eq('campaign_year', settings.year).order('calendar_day');
    if (e2) {
      if (isMissingTable(e2)) return { ok: false, missingTables: true, loadedAt: Date.now() };
      throw new Error(e2.message);
    }
    const promos = new Map((rows || []).map(r => [r.calendar_day, r]));
    const products = await loadProductsFor(rows || []);
    return { ok: true, settings, settingsRow: srow || null, promos, products, loadedAt: Date.now() };
  }

  async function loadProductsFor(rows) {
    const out = new Map();
    const beerIds = [...new Set(rows.map(r => r.beer_id).filter(Boolean))];
    const menuIds = [...new Set(rows.map(r => r.menu_item_id).filter(Boolean))];
    const jobs = [];
    if (beerIds.length) jobs.push(birreDb.from('birre').select('*').in('id', beerIds).then(({ data, error }) => {
      if (error) throw new Error('birre: ' + error.message);
      (data || []).forEach(b => { const p = core.normalizeBeer(b); out.set(p.key, p); });
    }));
    if (menuIds.length) jobs.push(supabase.from('menu_generale').select('*').in('id', menuIds).then(({ data, error }) => {
      if (error) throw new Error('menu_generale: ' + error.message);
      (data || []).forEach(m => { const p = core.normalizeMenuItem(m); out.set(p.key, p); });
    }));
    await Promise.all(jobs);
    return out;
  }

  async function getSnapshot(maxAge = PUBLIC_MAX_AGE) {
    if (snapshot && Date.now() - snapshot.loadedAt < maxAge) return snapshot;
    if (!loading) {
      loading = loadSnapshot()
        .then(s => { snapshot = s; return s; })
        .finally(() => { loading = null; });
    }
    try { return await loading; }
    catch (err) {
      // database lento o non raggiungibile: meglio dati vecchi di qualche minuto che nessun calendario
      if (snapshot && Date.now() - snapshot.loadedAt < 10 * 60 * 1000) { logger.warn('Calendario: uso dati in cache (' + err.message + ')'); return snapshot; }
      throw err;
    }
  }

  const invalidate = () => { snapshot = null; };

  // ===========================================================================
  // VISTE PUBBLICHE
  // ===========================================================================

  const HIDDEN = (at, extra) => ({ serverNow: at.toISOString(), visible: false, nextChangeAt: null, ...extra });

  function publicCalendar(snap, at = now()) {
    if (!snap.ok) return { payload: HIDDEN(at), calendar: null };
    const calendar = core.computeCalendar({ settings: snap.settings, promos: snap.promos, products: snap.products, now: at });
    return { payload: core.publicCalendarPayload({ settings: snap.settings, calendar, now: at }), calendar };
  }

  function publicDay(snap, day, at = now()) {
    const { payload, calendar } = publicCalendar(snap, at);
    if (!calendar || !calendar.visible) return { state: 'closed', day, promo: null };
    const door = calendar.doors.find(d => d.day === day);
    if (!door) return { state: 'invalid', day, promo: null };
    const base = { state: door.state, day, date: door.date, isToday: door.isToday };
    if (door.state === 'available' || door.state === 'expired') {
      return { ...base, promo: calendar.dayViews.get(day) || null };
    }
    if (door.unlocksAt) base.unlocksAt = door.unlocksAt;
    return { ...base, promo: null };      // casella futura / vuota / non disponibile: nessun contenuto
  }

  const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  app.get('/api/advent/calendar', noStore, async (req, res) => {
    try {
      const snap = await getSnapshot();
      res.json({ success: true, data: publicCalendar(snap).payload });
    } catch (err) {
      logger.error('GET /api/advent/calendar', err);
      res.status(503).json({ success: false, message: 'Calendario temporaneamente non disponibile' });
    }
  });

  app.get('/api/advent/today', noStore, async (req, res) => {
    try {
      const snap = await getSnapshot();
      const { payload } = publicCalendar(snap);
      if (!payload.visible) return res.json({ success: true, data: { state: 'closed', promo: null } });
      res.json({ success: true, data: publicDay(snap, payload.todayDay) });
    } catch (err) {
      logger.error('GET /api/advent/today', err);
      res.status(503).json({ success: false, message: 'Calendario temporaneamente non disponibile' });
    }
  });

  app.get('/api/advent/day/:day', noStore, async (req, res) => {
    const day = /^\d{1,2}$/.test(req.params.day) ? parseInt(req.params.day, 10) : NaN;
    if (!Number.isInteger(day) || day < 1 || day > core.MAX_DOORS) return res.status(400).json({ success: false, message: 'Casella non valida' });
    try {
      res.json({ success: true, data: publicDay(await getSnapshot(), day) });
    } catch (err) {
      logger.error('GET /api/advent/day/:day', err);
      res.status(503).json({ success: false, message: 'Calendario temporaneamente non disponibile' });
    }
  });

  // ===========================================================================
  // PUSH IN TEMPO REALE
  // ===========================================================================

  /** Ricalcola il calendario pubblico e, se è cambiato qualcosa, lo manda a tutti i menu aperti. */
  async function broadcastIfChanged(maxAge = TICK_MAX_AGE, force = false) {
    try {
      const snap = await getSnapshot(maxAge);
      const { payload } = publicCalendar(snap);
      const sig = core.calendarSignature(payload);
      if (force || sig !== lastSignature) {
        lastSignature = sig;
        io.emit('advent_aggiornato', payload);
        logger.info(`Calendario aggiornato → client (visibile=${payload.visible}${payload.todayDay ? ', oggi=casella ' + payload.todayDay : ''})`);
      }
    } catch (err) { logger.error('Calendario: aggiornamento realtime fallito', err); }
  }

  /** Dopo una modifica dell'admin: dati freschi, push ai clienti, segnale (senza contenuti) agli admin. */
  async function afterAdminChange() {
    invalidate();
    await broadcastIfChanged(0, true);
    io.emit('admin_advent_changed');   // niente payload: le bozze non viaggiano mai su canali pubblici
  }

  // Passaggio di mezzanotte, inizio/fine di una promozione e modifiche dirette dal database
  const timer = setInterval(() => { broadcastIfChanged(); }, tickMs);
  if (timer.unref) timer.unref();

  io.on('connection', async (socket) => {
    try {
      const { payload } = publicCalendar(await getSnapshot());
      socket.emit('advent_aggiornato', payload);
    } catch (err) { /* il menu funziona comunque: il banner resta nascosto */ }
  });

  let rtDebounce = null;
  try {
    supabase.channel('public:advent')
      .on('postgres_changes', { event: '*', schema: 'public', table: T_PROMO }, () => rtChange())
      .on('postgres_changes', { event: '*', schema: 'public', table: T_SETTINGS }, () => rtChange())
      .subscribe();
  } catch (err) { logger.warn('Calendario: realtime Supabase non attivo (' + err.message + ')'); }
  function rtChange() {
    clearTimeout(rtDebounce);
    rtDebounce = setTimeout(() => afterAdminChange(), 400);
  }

  // ===========================================================================
  // ADMIN — catalogo prodotti selezionabili
  // ===========================================================================

  async function fetchProduct(ref) {
    if (!ref) return null;
    if (ref.source === 'birre') {
      const { data, error } = await birreDb.from('birre').select('*').eq('id', ref.id).maybeSingle();
      if (error) throw new Error(error.message);
      return core.normalizeBeer(data);
    }
    const { data, error } = await supabase.from('menu_generale').select('*').eq('id', ref.id).maybeSingle();
    if (error) throw new Error(error.message);
    return core.normalizeMenuItem(data);
  }

  const productForAdmin = p => ({
    source: p.source, id: p.id, key: p.key, kind: p.kind,
    name: p.name, headline: p.headline, maker: p.maker, style: p.style, abv: p.abv,
    image: p.image, available: p.available, alcoholic: p.alcoholic, unsupportedPricing: p.unsupportedPricing,
    lines: p.lines.map(l => ({ label: l.label, volume: l.volume, price: l.cents / 100 })),
  });

  async function fetchCatalog() {
    const [birre, menu] = await Promise.all([
      birreDb.from('birre').select('*').order('nome'),
      supabase.from('menu_generale').select('*').order('name'),
    ]);
    if (birre.error) throw new Error('birre: ' + birre.error.message);
    if (menu.error) throw new Error('menu_generale: ' + menu.error.message);
    return [
      ...(birre.data || []).map(core.normalizeBeer).map(productForAdmin),
      ...(menu.data || []).map(core.normalizeMenuItem).map(productForAdmin),
    ];
  }

  // ===========================================================================
  // ADMIN — viste
  // ===========================================================================

  function adminPromoView(row, settings) {
    const tz = settings.timezone;
    const win = core.promoWindow(settings, row, row.calendar_day);
    const date = core.dayDate(settings, row.calendar_day);
    let startTime = null, endTime = null, endNextDay = false;
    if (row.starts_at) startTime = core.hmOf(new Date(row.starts_at), tz);
    if (row.expires_at) {
      endTime = core.hmOf(new Date(row.expires_at), tz);
      endNextDay = core.todayYmd(new Date(row.expires_at), tz) > date;
    }
    return {
      id: row.id, day: row.calendar_day, title: row.title, description: row.description || '',
      badge_text: row.badge_text || '', terms: row.terms || '', image_url: row.custom_image_url || '',
      product: row.beer_id ? { source: 'birre', id: row.beer_id } : row.menu_item_id ? { source: 'menu', id: row.menu_item_id } : null,
      discount_type: row.discount_type, discount_value: row.discount_value,
      is_alcohol: !!row.is_alcohol, status: row.status, enabled: !!row.enabled,
      start_time: startTime, end_time: endTime, end_next_day: endNextDay,
      effective: { startsAt: win.startsAt.toISOString(), expiresAt: win.expiresAt.toISOString() },
      updated_at: row.updated_at,
    };
  }

  function adminDayView(snap, day, at) {
    const settings = snap.settings;
    const row = snap.promos.get(day) || null;
    const date = core.dayDate(settings, day);
    const out = { day, date, status: 'missing', promo: null, product: null, pricing: null, warnings: [] };
    if (!row) return out;
    out.promo = adminPromoView(row, settings);
    const ref = core.productRefOfRow(row);
    const product = ref ? snap.products.get(ref.key) || null : null;
    if (product) out.product = productForAdmin(product);
    if (ref && !product) out.warnings.push('Il prodotto collegato non esiste più nel menu.');
    else if (product && !product.available) out.warnings.push('Il prodotto collegato non è disponibile: ai clienti la casella risulta «non disponibile».');
    if (product && row.discount_type !== 'none') {
      const pr = core.computePricing(product, row.discount_type, row.discount_value);
      if (pr && pr.error) out.warnings.push(pr.error);
      else out.pricing = pr;
    }
    const win = core.promoWindow(settings, row, day);
    if (row.status === 'draft') out.status = 'draft';
    else if (!row.enabled) out.status = 'disabled';
    else if (at < win.startsAt) out.status = 'scheduled';
    else if (at >= win.expiresAt) out.status = 'expired';
    else out.status = 'live';
    return out;
  }

  async function adminOverview(at = now()) {
    const snap = await getSnapshot(0);
    if (!snap.ok) return { ready: false, serverNow: at.toISOString() };
    const settings = snap.settings;
    const count = core.doorCount(settings);
    const days = [];
    for (let d = 1; d <= count; d++) days.push(adminDayView(snap, d, at));
    const calendar = core.computeCalendar({ settings, promos: snap.promos, products: snap.products, now: at });
    return {
      ready: true, serverNow: at.toISOString(), today: calendar.today, campaignVisible: calendar.visible,
      settings, doorCount: count, days,
    };
  }

  // ===========================================================================
  // ADMIN — API
  // ===========================================================================

  const fail = (res, err, label) => {
    const known = err instanceof core.ValidationError || err.status;
    if (!known) logger.error(label, err);
    res.status(err.status || 500).json({ success: false, message: known ? err.message : 'Errore interno' });
  };
  const httpError = (status, message) => Object.assign(new Error(message), { status });

  async function requireReady() {
    const snap = await getSnapshot(0);
    if (!snap.ok) throw httpError(409, 'Il calendario non è ancora configurato nel database: esegui supabase/advent_calendar.sql nell\'SQL Editor di Supabase.');
    return snap;
  }

  function parseDay(req, settings) {
    const day = /^\d{1,2}$/.test(req.params.day) ? parseInt(req.params.day, 10) : NaN;
    if (!Number.isInteger(day) || day < 1 || day > core.doorCount(settings)) throw new core.ValidationError('Casella non valida.');
    return day;
  }

  app.get('/api/admin/advent', requireAdmin, noStore, async (req, res) => {
    try { res.json({ success: true, data: await adminOverview() }); }
    catch (err) { fail(res, err, 'GET /api/admin/advent'); }
  });

  app.get('/api/admin/advent/products', requireAdmin, noStore, async (req, res) => {
    try { res.json({ success: true, data: await fetchCatalog() }); }
    catch (err) { fail(res, err, 'GET /api/admin/advent/products'); }
  });

  // Impostazioni della campagna (date, fuso orario, interruttore di emergenza...)
  app.put('/api/admin/advent/settings', requireAdmin, async (req, res) => {
    try {
      const snap = await requireReady();
      const next = core.validateSettingsInput(req.body, snap.settings);
      // la colonna degli orari per giorno esiste solo dopo aver rieseguito advent_calendar.sql: finché manca, il resto si salva lo stesso
      const wantsWeekday = Object.keys(next.weekdayClosing || {}).length > 0 || Object.keys(snap.settings.weekdayClosing || {}).length > 0;
      let { error } = await supabase.from(T_SETTINGS).upsert({ id: 1, ...core.settingsToRow(next, { withWeekday: wantsWeekday }) }, { onConflict: 'id' });
      if (error && wantsWeekday && (error.code === 'PGRST204' || /weekday_closing/i.test(error.message || ''))) {
        throw httpError(409, 'Per salvare gli orari per giorno esegui di nuovo supabase/advent_calendar.sql nell\'SQL Editor di Supabase (è sicuro rilanciarlo), poi riprova.');
      }
      if (error) throw new Error(error.message);
      logger.info(`Calendario: impostazioni aggiornate (attivo=${next.enabled}, ${next.startDate} → ${next.endDate}, ${next.timezone})`);
      await afterAdminChange();
      res.json({ success: true, data: await adminOverview() });
    } catch (err) { fail(res, err, 'PUT /api/admin/advent/settings'); }
  });

  // Crea / aggiorna la promozione di una casella (o la sposta in un altro giorno con target_day)
  app.put('/api/admin/advent/promotions/:day', requireAdmin, async (req, res) => {
    try {
      const snap = await requireReady();
      const { settings } = snap;
      const day = parseDay(req, settings);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      let finalDay = day;
      if (body.target_day !== undefined && body.target_day !== null && body.target_day !== '') {
        finalDay = Number(body.target_day);
        if (!Number.isInteger(finalDay) || finalDay < 1 || finalDay > core.doorCount(settings)) throw new core.ValidationError('Giorno di destinazione non valido.');
      }
      const ref = core.parseProductRef(body.product);
      const product = await fetchProduct(ref);
      const fields = core.validatePromoInput(body, { settings, day: finalDay, product, publish: false });

      const { data: current, error: e0 } = await supabase.from(T_PROMO).select('*').eq('campaign_year', settings.year).eq('calendar_day', day).maybeSingle();
      if (e0) throw new Error(e0.message);
      if (finalDay !== day) {
        const { data: occupied, error: eo } = await supabase.from(T_PROMO).select('id').eq('campaign_year', settings.year).eq('calendar_day', finalDay).maybeSingle();
        if (eo) throw new Error(eo.message);
        if (occupied) throw httpError(409, `La casella ${finalDay} ha già una promozione: liberala prima.`);
      }

      let saved;
      if (current) {
        const r = await supabase.from(T_PROMO).update({ ...fields, calendar_day: finalDay }).eq('id', current.id).select().single();
        if (r.error) throw dbError(r.error);
        saved = r.data;
      } else {
        const r = await supabase.from(T_PROMO).insert({ ...fields, campaign_year: settings.year, calendar_day: finalDay }).select().single();
        if (r.error) throw dbError(r.error);
        saved = r.data;
      }
      logger.info(`Calendario: casella ${finalDay} salvata (${saved.status}${saved.enabled ? '' : ', disattivata'})`);
      await afterAdminChange();
      res.json({ success: true, data: await adminOverview(), saved: { day: saved.calendar_day } });
    } catch (err) { fail(res, err, 'PUT /api/admin/advent/promotions/:day'); }
  });

  function dbError(error) {
    if (error.code === '23505') return httpError(409, 'Esiste già una promozione per questa casella.');
    if (error.code === '23514') return new core.ValidationError('Valori non validi per il database: ' + (error.message || '').replace(/^.*constraint\s+"?([^"]+)"?.*$/i, '$1'));
    return new Error(error.message);
  }

  // Pubblica / rimetti in bozza
  app.post('/api/admin/advent/promotions/:day/publish', requireAdmin, async (req, res) => {
    try {
      const snap = await requireReady();
      const day = parseDay(req, snap.settings);
      const row = snap.promos.get(day);
      if (!row) throw httpError(404, 'Questa casella non ha ancora una promozione.');
      const publish = req.body && req.body.published !== false;
      if (publish) {
        // stesse regole del salvataggio con pubblicazione
        const ref = core.productRefOfRow(row);
        const product = await fetchProduct(ref && { source: ref.source, id: ref.id });
        const adminView = adminPromoView(row, snap.settings);
        core.validatePromoInput({ ...adminView, badge_text: row.badge_text, status: 'published' }, { settings: snap.settings, day, product, publish: true });
      }
      const { error } = await supabase.from(T_PROMO).update({ status: publish ? 'published' : 'draft' }).eq('id', row.id);
      if (error) throw dbError(error);
      logger.info(`Calendario: casella ${day} → ${publish ? 'pubblicata' : 'bozza'}`);
      await afterAdminChange();
      res.json({ success: true, data: await adminOverview() });
    } catch (err) { fail(res, err, 'POST /api/admin/advent/promotions/:day/publish'); }
  });

  // Attiva / disattiva (resta pubblicata ma non è visibile ai clienti)
  app.post('/api/admin/advent/promotions/:day/enabled', requireAdmin, async (req, res) => {
    try {
      const snap = await requireReady();
      const day = parseDay(req, snap.settings);
      const row = snap.promos.get(day);
      if (!row) throw httpError(404, 'Questa casella non ha ancora una promozione.');
      const enabled = !!(req.body && req.body.enabled);
      const { error } = await supabase.from(T_PROMO).update({ enabled }).eq('id', row.id);
      if (error) throw dbError(error);
      logger.info(`Calendario: casella ${day} → ${enabled ? 'attivata' : 'disattivata'}`);
      await afterAdminChange();
      res.json({ success: true, data: await adminOverview() });
    } catch (err) { fail(res, err, 'POST /api/admin/advent/promotions/:day/enabled'); }
  });

  // Svuota la casella
  app.delete('/api/admin/advent/promotions/:day', requireAdmin, async (req, res) => {
    try {
      const snap = await requireReady();
      const day = parseDay(req, snap.settings);
      const row = snap.promos.get(day);
      if (!row) throw httpError(404, 'Questa casella è già vuota.');
      const { error } = await supabase.from(T_PROMO).delete().eq('id', row.id);
      if (error) throw dbError(error);
      logger.info(`Calendario: casella ${day} svuotata`);
      await afterAdminChange();
      res.json({ success: true, data: await adminOverview() });
    } catch (err) { fail(res, err, 'DELETE /api/admin/advent/promotions/:day'); }
  });

  // Anteprima cliente: il calendario com'è in una data/ora qualsiasi (ora di Roma), anche con bozze
  // o con una promozione non ancora salvata. Solo admin: i clienti non possono simulare nessuna data.
  app.post('/api/admin/advent/preview', requireAdmin, noStore, async (req, res) => {
    try {
      const snap = await requireReady();
      const { settings } = snap;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      let at = now();
      if (body.at) {
        const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/.exec(String(body.at));
        const d = m && core.parseYmd(m[1]);
        const t = m && core.parseHm(m[2]);
        if (!d || !t) throw new core.ValidationError('Data di anteprima non valida.');
        at = core.zonedToUtc(d.y, d.m, d.d, t.h, t.mi, settings.timezone);
      }
      const promos = new Map(snap.promos);
      const products = new Map(snap.products);
      let includeDrafts = !!body.includeDrafts;
      if (body.promo) {
        const day = parseDay({ params: { day: String(body.promo.day) } }, settings);
        const product = await fetchProduct(core.parseProductRef(body.promo.product));
        const fields = core.validatePromoInput(body.promo, { settings, day, product, publish: false });
        promos.set(day, { id: 'preview', ...fields, calendar_day: day, status: 'published', enabled: true });
        if (product) products.set(product.key, product);
        includeDrafts = includeDrafts || false;
      }
      const calendar = core.computeCalendar({ settings: { ...settings, enabled: true }, promos, products, now: at, includeDrafts });
      const payload = core.publicCalendarPayload({ settings, calendar, now: at });
      const days = {};
      calendar.dayViews.forEach((v, d) => { days[d] = v; });
      res.json({ success: true, data: { calendar: payload, days, at: at.toISOString() } });
    } catch (err) { fail(res, err, 'POST /api/admin/advent/preview'); }
  });

  // ===========================================================================
  // AVVIO: mai bloccante
  // ===========================================================================

  const ready = getSnapshot(0).then(s => {
    if (!s.ok) logger.warn('Calendario dell\'Avvento: tabelle non trovate. Esegui supabase/advent_calendar.sql — intanto il menu funziona normalmente e il calendario resta nascosto.');
    else logger.info(`Calendario dell'Avvento pronto — ${s.promos.size} caselle configurate (anno ${s.settings.year}, campagna ${s.settings.enabled ? 'attiva' : 'DISATTIVATA'}).`);
  }).catch(err => logger.warn('Calendario dell\'Avvento non inizializzato: ' + err.message));

  return { ready, getSnapshot, publicCalendar, publicDay, invalidate, broadcastIfChanged, stop: () => clearInterval(timer) };
};
