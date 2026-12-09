'use strict';
/**
 * BLACKOUT CHRISTMAS — logica pura del Calendario dell'Avvento.
 *
 * Nessun accesso a database, rete o orologio: tutte le funzioni ricevono "now" dall'esterno,
 * così si possono testare con qualsiasi data (30 novembre, mezzanotte, 25 dicembre...).
 * Il server è l'unica fonte del tempo: il browser del cliente non decide mai cosa si sblocca.
 */

const crypto = require('crypto');

const DEFAULT_TZ = 'Europe/Rome';
const MS_MIN = 60 * 1000;
const MS_DAY = 24 * 60 * MS_MIN;
const MAX_DOORS = 24;

const LIMITS = { title: 80, description: 400, badge: 24, terms: 600, imageUrl: 500 };
const PERCENT_MIN = 1;
const PERCENT_MAX = 90;       // sconti oltre il 90% sono quasi certamente un errore di battitura

class ValidationError extends Error {
  constructor(message) { super(message); this.name = 'ValidationError'; this.status = 400; }
}

// =============================================================================
// DATE E FUSO ORARIO
// =============================================================================

const fmtCache = new Map();
function dtf(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try { dtf(tz); return true; } catch { return false; }
}

/** Anno/mese/giorno/ore/minuti/secondi di un istante, letti nel fuso indicato. */
function tzParts(date, tz = DEFAULT_TZ) {
  const out = {};
  for (const p of dtf(tz).formatToParts(date)) if (p.type !== 'literal') out[p.type] = parseInt(p.value, 10);
  return { y: out.year, m: out.month, d: out.day, h: out.hour, mi: out.minute, s: out.second };
}

const pad = (n, l = 2) => String(n).padStart(l, '0');
const ymdStr = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** "YYYY-MM-DD" valido (data realmente esistente) → {y,m,d}, altrimenti null. */
function parseYmd(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof str === 'string' ? str.trim() : '');
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

/** "HH:MM" (o "HH:MM:SS") → {h, mi}; null se non valido. */
function parseHm(str) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(typeof str === 'string' ? str.trim() : '');
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 23 || mi > 59) return null;
  return { h, mi };
}

function addDaysYmd(str, n) {
  const p = parseYmd(str);
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return ymdStr(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

function diffDaysYmd(a, b) {            // b - a, in giorni
  const pa = parseYmd(a), pb = parseYmd(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / MS_DAY);
}

/** Ora locale (anno, mese, giorno, ore, minuti) nel fuso `tz` → istante UTC corretto (gestisce l'ora legale). */
function zonedToUtc(y, m, d, h, mi, tz = DEFAULT_TZ) {
  const wall = Date.UTC(y, m - 1, d, h, mi, 0);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const p = tzParts(new Date(guess), tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
    const diff = wall - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

/** Istante in cui comincia (alle 00:00 locali) il giorno "YYYY-MM-DD" nel fuso `tz`. */
function startOfDay(ymd, tz = DEFAULT_TZ) {
  const p = parseYmd(ymd);
  return zonedToUtc(p.y, p.m, p.d, 0, 0, tz);
}

/** "YYYY-MM-DD" del giorno corrente nel fuso `tz`. */
function todayYmd(now, tz = DEFAULT_TZ) {
  const p = tzParts(now, tz);
  return ymdStr(p.y, p.m, p.d);
}

/** "HH:MM" locale di un istante. */
function hmOf(date, tz = DEFAULT_TZ) {
  const p = tzParts(date, tz);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

// =============================================================================
// IMPOSTAZIONI DELLA CAMPAGNA
// =============================================================================

const hm5 = v => (typeof v === 'string' ? v.slice(0, 5) : v);

const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  year: 2026,
  startDate: '2026-12-01',
  endDate: '2026-12-24',
  timezone: DEFAULT_TZ,
  title: 'BLACKOUT CHRISTMAS',
  tagline: 'Una sorpresa nuova ogni giorno.',
  defaultStartTime: '00:00',
  defaultClosingTime: '00:00',
  defaultClosingNextDay: true,   // di default ogni sorpresa vale fino a mezzanotte
  weekdayClosing: Object.freeze({}),   // chiusure diverse per giorno della settimana, es. { fri: '03:00', sat: '03:00' }
});

/** Giorni della settimana come li restituisce Date#getUTCDay (0 = domenica). */
const WEEKDAY_KEYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
const weekdayKeyOf = ymd => { const p = parseYmd(ymd); return WEEKDAY_KEYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]; };

/** Tiene solo i giorni noti con un orario valido (HH:MM); il resto viene ignorato. */
function cleanWeekdayClosing(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const k of WEEKDAY_KEYS) {
    const v = hm5(obj[k]);
    if (typeof v === 'string' && v !== '' && parseHm(v)) out[k] = v;
  }
  return out;
}

/** Riga del database → impostazioni (camelCase). Valori mancanti o rovinati → default. */
function normalizeSettings(row) {
  const r = row || {};
  const d = DEFAULT_SETTINGS;
  const s = {
    enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
    year: Number.isInteger(r.year) ? r.year : d.year,
    startDate: parseYmd(r.start_date) ? String(r.start_date).slice(0, 10) : d.startDate,
    endDate: parseYmd(r.end_date) ? String(r.end_date).slice(0, 10) : d.endDate,
    timezone: isValidTimezone(r.timezone) ? r.timezone : d.timezone,
    title: (typeof r.title === 'string' && r.title.trim()) || d.title,
    tagline: (typeof r.tagline === 'string' && r.tagline.trim()) || d.tagline,
    defaultStartTime: parseHm(hm5(r.default_start_time)) ? hm5(r.default_start_time) : d.defaultStartTime,
    defaultClosingTime: parseHm(hm5(r.default_closing_time)) ? hm5(r.default_closing_time) : d.defaultClosingTime,
    defaultClosingNextDay: r.default_closing_next_day === undefined ? d.defaultClosingNextDay : !!r.default_closing_next_day,
    weekdayClosing: cleanWeekdayClosing(r.weekday_closing),
  };
  if (diffDaysYmd(s.startDate, s.endDate) < 0) s.endDate = s.startDate;
  return s;
}

/** Quante caselle ha il calendario (da data di inizio a data di fine, massimo 24). */
function doorCount(settings) {
  return Math.max(1, Math.min(MAX_DOORS, diffDaysYmd(settings.startDate, settings.endDate) + 1));
}

/** La casella N si apre nel giorno startDate + (N-1). */
function dayDate(settings, day) {
  return addDaysYmd(settings.startDate, day - 1);
}

/** `withWeekday`: scrive anche la colonna degli orari per giorno (esiste solo dopo aver rieseguito advent_calendar.sql). */
function settingsToRow(s, { withWeekday = true } = {}) {
  const row = {
    enabled: s.enabled,
    year: s.year,
    start_date: s.startDate,
    end_date: s.endDate,
    timezone: s.timezone,
    title: s.title,
    tagline: s.tagline,
    default_start_time: s.defaultStartTime,
    default_closing_time: s.defaultClosingTime,
    default_closing_next_day: s.defaultClosingNextDay,
  };
  if (withWeekday) row.weekday_closing = cleanWeekdayClosing(s.weekdayClosing);
  return row;
}

/** Valida la modifica delle impostazioni inviata dall'admin e restituisce le nuove impostazioni complete. */
function validateSettingsInput(input, current) {
  const body = input && typeof input === 'object' ? input : {};
  const next = { ...current };
  if (body.enabled !== undefined) next.enabled = !!body.enabled;
  if (body.year !== undefined) {
    const y = Number(body.year);
    if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new ValidationError('Anno non valido.');
    next.year = y;
  }
  if (body.startDate !== undefined) {
    if (!parseYmd(body.startDate)) throw new ValidationError('Data di inizio non valida (formato AAAA-MM-GG).');
    next.startDate = body.startDate;
  }
  if (body.endDate !== undefined) {
    if (!parseYmd(body.endDate)) throw new ValidationError('Data di fine non valida (formato AAAA-MM-GG).');
    next.endDate = body.endDate;
  }
  if (body.timezone !== undefined) {
    if (!isValidTimezone(body.timezone)) throw new ValidationError('Fuso orario non valido.');
    next.timezone = body.timezone;
  }
  if (body.title !== undefined) next.title = cleanText(body.title, 60, 'Titolo campagna', true);
  if (body.tagline !== undefined) next.tagline = cleanText(body.tagline, 100, 'Sottotitolo campagna', true);
  for (const [key, label] of [['defaultStartTime', 'Orario di inizio'], ['defaultClosingTime', 'Orario di chiusura']]) {
    if (body[key] !== undefined) {
      if (!parseHm(body[key])) throw new ValidationError(`${label} non valido (formato HH:MM).`);
      next[key] = hm5(body[key]);
    }
  }
  if (body.defaultClosingNextDay !== undefined) next.defaultClosingNextDay = !!body.defaultClosingNextDay;
  if (body.weekdayClosing !== undefined) {
    const w = body.weekdayClosing;
    if (!w || typeof w !== 'object' || Array.isArray(w)) throw new ValidationError('Orari per giorno non validi.');
    const out = {};
    for (const k of WEEKDAY_KEYS) {
      const v = w[k];
      if (v === undefined || v === null || v === '') continue;
      if (!parseHm(v)) throw new ValidationError('Orario di chiusura non valido (formato HH:MM).');
      out[k] = hm5(v);
    }
    next.weekdayClosing = out;
  }

  if (parseYmd(next.startDate).y !== next.year) throw new ValidationError("L'anno deve coincidere con quello della data di inizio.");
  const len = diffDaysYmd(next.startDate, next.endDate) + 1;
  if (len < 1) throw new ValidationError('La data di fine non può precedere quella di inizio.');
  if (len > MAX_DOORS) throw new ValidationError(`Il calendario può avere al massimo ${MAX_DOORS} caselle.`);
  return next;
}

// =============================================================================
// SANIFICAZIONE TESTI E URL
// =============================================================================

/** Toglie caratteri di controllo e tag HTML; solleva errore se supera la lunghezza massima. */
function cleanText(value, max, label, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new ValidationError(`${label}: testo non valido.`);
  let t = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029]/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (required && !t) throw new ValidationError(`${label} obbligatorio.`);
  if (t.length > max) throw new ValidationError(`${label}: massimo ${max} caratteri (ora ${t.length}).`);
  return t;
}

/** Accetta solo percorsi locali (/images/...) o URL https. Mai javascript:, data:, http:. */
function cleanImageUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ValidationError('URL immagine non valido.');
  let u = value.trim();
  if (!u) return null;
  if (u.length > LIMITS.imageUrl) throw new ValidationError('URL immagine troppo lungo.');
  if (/^(public\/)?images\//.test(u)) u = '/' + u;
  if (u.startsWith('/')) {
    if (u.startsWith('//') || u.includes('..') || !/^\/[A-Za-z0-9_\-./%]+$/.test(u)) throw new ValidationError('Percorso immagine non valido.');
    return u;
  }
  if (/^https:\/\/[^\s<>"'`\\]+$/i.test(u)) {
    try { new URL(u); return u; } catch { /* cade nell'errore sotto */ }
  }
  throw new ValidationError('L\'immagine deve essere un percorso come /images/nome.png oppure un URL https.');
}

// =============================================================================
// PRODOTTI (birre + voci del menu) E PREZZI
// =============================================================================

const toCents = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100));
const centsToEuro = c => c / 100;

let MenuConfigRef = null;
function menuConfig() {
  if (!MenuConfigRef) {
    try { require('./public/menu-config.js'); MenuConfigRef = global.MenuConfig || false; } catch { MenuConfigRef = false; }
  }
  return MenuConfigRef;
}
const ALCOHOL_SUBCATEGORIES = new Set(['cocktail', 'gin', 'rum', 'whisky', 'tequila', 'vini', 'amari', 'grappe']);
const RE_VINO_PRICES = /^\s*Bottiglia\s*€?\s*\d/i;

const productKey = (source, id) => `${source}:${id}`;

/** Riga della tabella `birre` → prodotto normalizzato. */
function normalizeBeer(row) {
  if (!row) return null;
  const lines = [];
  if (row.formato === 'spina') {
    if (toCents(row.prezzo_piccola) !== null) lines.push({ label: 'Piccola', volume: row.volume_piccola || '0,2 L', cents: toCents(row.prezzo_piccola) });
    if (toCents(row.prezzo_media) !== null) lines.push({ label: 'Media', volume: row.volume_media || '0,4 L', cents: toCents(row.prezzo_media) });
  } else if (toCents(row.prezzo_unico) !== null) {
    lines.push({ label: 'Lattina', volume: null, cents: toCents(row.prezzo_unico) });
  }
  const abv = Number(row.gradazione_alcolica);
  return {
    source: 'birre',
    id: row.id,
    key: productKey('birre', row.id),
    kind: row.formato === 'spina' ? 'spina' : 'lattina',
    name: row.nome,
    headline: row.tipologia || row.nome,
    maker: row.birrificio || null,
    style: row.tipologia || null,
    abv: Number.isFinite(abv) ? abv : null,
    description: null,                       // le birre non hanno descrizione: non se ne inventa una
    image: row.immagine_url || null,
    available: row.disponibile !== false,
    alcoholic: !row.analcolico && Number.isFinite(abv) && abv > 0,
    glutenFree: !!row.gluten_free,
    nonAlcoholic: !!row.analcolico,
    lines,
    unsupportedPricing: false,
  };
}

/** Riga di `menu_generale` → prodotto normalizzato. */
function normalizeMenuItem(row) {
  if (!row) return null;
  const mc = menuConfig();
  const sub = mc ? mc.resolveSubCategory(row.macro_category, row.sub_category).key : String(row.sub_category || '').toLowerCase();
  const price = toCents(row.price);
  const wine = RE_VINO_PRICES.test(row.description || '');
  return {
    source: 'menu',
    id: row.id,
    key: productKey('menu', row.id),
    kind: 'menu',
    name: row.name,
    headline: row.name,
    maker: row.sub_category || null,
    style: null,
    abv: null,
    description: row.description || null,
    image: row.immagine_url || null,
    available: row.available !== false,
    alcoholic: row.macro_category === 'Drink' && ALCOHOL_SUBCATEGORIES.has(sub),
    glutenFree: false,
    nonAlcoholic: false,
    lines: price !== null && !wine ? [{ label: null, volume: null, cents: price }] : [],
    unsupportedPricing: wine,                // vini: prezzi calice/bottiglia dentro la descrizione
  };
}

/**
 * Prezzo originale e scontato calcolati SEMPRE dal prezzo attuale del prodotto.
 * Ritorna { type, value, lines:[{label, volume, original, final}], percentOff } oppure
 * { error } se lo sconto non è applicabile (prezzo fisso ≥ prezzo normale, prodotto senza prezzo...).
 */
function computePricing(product, discountType, discountValue) {
  if (!product || !discountType || discountType === 'none') return null;
  if (product.unsupportedPricing) return { error: 'Questo prodotto ha più prezzi nella descrizione (es. calice/bottiglia): usa una promozione personalizzata.' };
  if (!product.lines.length) return { error: 'Il prodotto collegato non ha un prezzo.' };
  const value = Number(discountValue);
  if (!Number.isFinite(value)) return { error: 'Valore dello sconto mancante.' };

  if (discountType === 'percent') {
    if (value < PERCENT_MIN || value > PERCENT_MAX) return { error: `La percentuale deve essere tra ${PERCENT_MIN}% e ${PERCENT_MAX}%.` };
    const keep = 10000 - Math.round(value * 100);
    const lines = product.lines.map(l => ({
      label: l.label, volume: l.volume,
      original: centsToEuro(l.cents),
      final: centsToEuro(Math.round(l.cents * keep / 10000)),
    }));
    return { type: 'percent', value, lines, percentOff: value };
  }

  if (discountType === 'fixed_price') {
    if (product.lines.length !== 1) return { error: 'Il prezzo fisso si usa solo con prodotti a prezzo unico: per le birre alla spina usa la percentuale.' };
    const orig = product.lines[0].cents;
    const fin = Math.round(value * 100);
    if (fin < 0) return { error: 'Il prezzo promozionale non può essere negativo.' };
    if (fin >= orig) return { error: `Il prezzo promozionale (${fmtEur(fin)}) deve essere inferiore al prezzo normale (${fmtEur(orig)}).` };
    const l = product.lines[0];
    return {
      type: 'fixed_price', value,
      lines: [{ label: l.label, volume: l.volume, original: centsToEuro(orig), final: centsToEuro(fin) }],
      percentOff: Math.round((1 - fin / orig) * 100),
    };
  }
  return { error: 'Tipo di sconto non valido.' };
}

const fmtEur = c => '€' + (c / 100).toFixed(2).replace('.', ',');

// =============================================================================
// FINESTRA DI VALIDITÀ DI UNA PROMOZIONE
// =============================================================================

/** Istanti di inizio e fine validità (espliciti nel record, altrimenti quelli di default della campagna). */
function promoWindow(settings, promo, day) {
  const tz = settings.timezone;
  const date = dayDate(settings, day);
  const p = parseYmd(date);
  const st = parseHm(settings.defaultStartTime) || { h: 0, mi: 0 };
  // la chiusura dipende dal giorno in cui la sorpresa si apre (es. venerdì e sabato si chiude più tardi)
  const closing = (settings.weekdayClosing || {})[weekdayKeyOf(date)] || settings.defaultClosingTime;
  const en = parseHm(closing) || { h: 0, mi: 0 };
  const startsAt = promo && promo.starts_at ? new Date(promo.starts_at) : zonedToUtc(p.y, p.m, p.d, st.h, st.mi, tz);
  let expiresAt;
  if (promo && promo.expires_at) expiresAt = new Date(promo.expires_at);
  else {
    const endDate = parseYmd(settings.defaultClosingNextDay ? addDaysYmd(date, 1) : date);
    expiresAt = zonedToUtc(endDate.y, endDate.m, endDate.d, en.h, en.mi, tz);
  }
  return { startsAt, expiresAt, date };
}

// =============================================================================
// VALIDAZIONE DI UNA PROMOZIONE (input admin → riga del database)
// =============================================================================

const PRODUCT_SOURCES = new Set(['birre', 'menu']);

/** Estrae e controlla il riferimento al prodotto; non verifica ancora che esista nel database. */
function parseProductRef(input) {
  const ref = input && typeof input === 'object' ? input : null;
  if (!ref || ref.id === undefined || ref.id === null || ref.id === '') return null;
  if (!PRODUCT_SOURCES.has(ref.source)) throw new ValidationError('Origine del prodotto non valida.');
  const id = Number(ref.id);
  if (!Number.isInteger(id) || id < 1) throw new ValidationError('Prodotto non valido.');
  return { source: ref.source, id };
}

/**
 * Normalizza il form della promozione. `product` è il prodotto già letto dal database (o null).
 * Con `publish` vengono richiesti anche i campi indispensabili alla pubblicazione.
 */
function validatePromoInput(input, { settings, day, product, publish }) {
  const b = input && typeof input === 'object' ? input : {};
  const ref = parseProductRef(b.product);
  if (ref && !product) throw new ValidationError('Il prodotto selezionato non esiste più nel menu.');

  const title = cleanText(b.title, LIMITS.title, 'Titolo');
  const description = cleanText(b.description, LIMITS.description, 'Descrizione');
  const badge = cleanText(b.badge_text, LIMITS.badge, 'Etichetta');
  const terms = cleanText(b.terms, LIMITS.terms, 'Termini e condizioni');
  const image = cleanImageUrl(b.image_url);

  const discountType = b.discount_type === undefined || b.discount_type === null || b.discount_type === '' ? 'none' : b.discount_type;
  if (!['none', 'percent', 'fixed_price'].includes(discountType)) throw new ValidationError('Tipo di sconto non valido.');
  let discountValue = null;
  if (discountType !== 'none') {
    if (!ref) throw new ValidationError('Per applicare uno sconto devi scegliere un prodotto del menu (altrimenti usa una promozione personalizzata senza sconto).');
    if (b.discount_value === undefined || b.discount_value === null || b.discount_value === '') throw new ValidationError('Inserisci il valore dello sconto.');
    discountValue = Number(String(b.discount_value).replace(',', '.'));
    if (!Number.isFinite(discountValue)) throw new ValidationError('Valore dello sconto non valido.');
    discountValue = Math.round(discountValue * 100) / 100;
    const pricing = computePricing(product, discountType, discountValue);
    if (pricing && pricing.error) throw new ValidationError(pricing.error);
  }

  // Orari: se l'admin non ne indica, restano quelli di default della campagna (colonne NULL)
  const startRaw = b.start_time === undefined || b.start_time === null ? '' : String(b.start_time).trim();
  const endRaw = b.end_time === undefined || b.end_time === null ? '' : String(b.end_time).trim();
  let startsAt = null, expiresAt = null;
  if (startRaw || endRaw) {
    const tz = settings.timezone;
    const date = parseYmd(dayDate(settings, day));
    const st = parseHm(startRaw || settings.defaultStartTime);
    if (!st) throw new ValidationError('Orario di inizio non valido (HH:MM).');
    startsAt = zonedToUtc(date.y, date.m, date.d, st.h, st.mi, tz);
    if (endRaw) {
      const en = parseHm(endRaw);
      if (!en) throw new ValidationError('Orario di fine non valido (HH:MM).');
      const endDate = parseYmd(b.end_next_day ? addDaysYmd(dayDate(settings, day), 1) : dayDate(settings, day));
      expiresAt = zonedToUtc(endDate.y, endDate.m, endDate.d, en.h, en.mi, tz);
    } else {
      const w = promoWindow(settings, null, day);
      expiresAt = w.expiresAt;
    }
    if (expiresAt <= startsAt) throw new ValidationError("L'orario di fine deve essere successivo a quello di inizio (se chiudi dopo mezzanotte spunta «giorno dopo»).");
    // massimo fino alle 12:00 del giorno successivo: una sorpresa non deve diventare una promozione di più giorni
    const nd = parseYmd(addDaysYmd(dayDate(settings, day), 1));
    const limit = zonedToUtc(nd.y, nd.m, nd.d, 12, 0, tz);
    if (expiresAt > limit) throw new ValidationError('La promozione può restare valida al massimo fino alle 12:00 del giorno dopo.');
  }

  const status = b.status === 'published' ? 'published' : 'draft';
  const enabled = b.enabled === undefined ? true : !!b.enabled;
  const isAlcohol = !!b.is_alcohol || !!(product && product.alcoholic);

  if (status === 'published' || publish) {
    if (!title) throw new ValidationError('Per pubblicare serve un titolo.');
    if (!ref && !description) throw new ValidationError('Una promozione personalizzata (senza prodotto) ha bisogno di una descrizione.');
    if (product && !product.available) throw new ValidationError('Il prodotto selezionato non è disponibile nel menu: rendilo disponibile o sceglierne un altro.');
  }

  return {
    title, description: description || null, badge_text: badge || null, terms: terms || null,
    custom_image_url: image,
    menu_item_id: ref && ref.source === 'menu' ? ref.id : null,
    beer_id: ref && ref.source === 'birre' ? ref.id : null,
    discount_type: discountType, discount_value: discountValue,
    is_alcohol: isAlcohol,
    starts_at: startsAt ? startsAt.toISOString() : null,
    expires_at: expiresAt ? expiresAt.toISOString() : null,
    status, enabled,
  };
}

// =============================================================================
// VISTA PUBBLICA
// =============================================================================

function productRefOfRow(row) {
  if (row.beer_id) return { source: 'birre', id: row.beer_id, key: productKey('birre', row.beer_id) };
  if (row.menu_item_id) return { source: 'menu', id: row.menu_item_id, key: productKey('menu', row.menu_item_id) };
  return null;
}

const shortHash = obj => crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex').slice(0, 10);

/** Contenuto di una casella così come lo vede il cliente (nessun campo interno). */
function buildDayView({ settings, row, day, product, now, valid }) {
  const win = promoWindow(settings, row, day);
  const ref = productRefOfRow(row);
  const pricing = ref && product ? computePricing(product, row.discount_type, row.discount_value) : null;
  const pricingOk = !pricing || !pricing.error;
  const alcohol = !!row.is_alcohol || !!(product && product.alcoholic);

  const view = {
    day,
    date: win.date,
    valid: !!valid,
    title: row.title || '',
    description: row.description || null,
    badge: row.badge_text || null,
    alcohol,
    image: row.custom_image_url || (product && product.image) || null,
    terms: row.terms || null,
    validFrom: win.startsAt.toISOString(),
    validUntil: win.expiresAt.toISOString(),
    product: product ? {
      source: product.source,
      kind: product.kind,
      name: product.name,
      headline: product.headline,
      maker: product.maker,
      style: product.style,
      abv: product.abv,
      description: product.description,
      image: product.image,
      glutenFree: product.glutenFree,
      nonAlcoholic: product.nonAlcoholic,
    } : null,
    pricing: pricing && pricingOk ? {
      type: pricing.type, value: pricing.value, percentOff: pricing.percentOff, lines: pricing.lines,
    } : null,
  };
  view.rev = shortHash({ ...view, validFrom: undefined });
  return view;
}

/**
 * Stato di ogni casella a un certo istante.
 * `promos`: Map giorno → riga del database. `products`: Map "fonte:id" → prodotto normalizzato.
 * `includeDrafts` serve solo all'anteprima admin: tratta come pubblicate anche bozze e promozioni disattivate.
 */
function computeCalendar({ settings, promos, products, now, includeDrafts = false }) {
  const tz = settings.timezone;
  const today = todayYmd(now, tz);
  const count = doorCount(settings);
  const doors = [];
  const dayViews = new Map();
  const changePoints = [];

  for (let day = 1; day <= count; day++) {
    const date = dayDate(settings, day);
    const row = promos.get(day);
    const live = !!row && (includeDrafts || (row.enabled && row.status === 'published'));
    const door = { day, date, isToday: date === today, state: 'unconfigured' };

    if (date > today) {
      door.state = 'locked';
      if (live) changePoints.push(promoWindow(settings, row, day).startsAt);
    } else if (!live) {
      door.state = 'unconfigured';
    } else {
      const win = promoWindow(settings, row, day);
      const ref = productRefOfRow(row);
      const product = ref ? products.get(ref.key) || null : null;
      const isValid = now >= win.startsAt && now < win.expiresAt;
      const view = buildDayView({ settings, row, day, product, now, valid: isValid });
      if (now < win.startsAt) {
        door.state = 'locked';                 // oggi, ma prima dell'orario di inizio scelto dall'admin
        door.unlocksAt = win.startsAt.toISOString();
        changePoints.push(win.startsAt);
      } else if (isValid) {
        const productOk = !ref || !!(product && product.available && (view.pricing || row.discount_type === 'none'));
        door.state = productOk ? 'available' : 'unavailable';
        changePoints.push(win.expiresAt);
        door.rev = view.rev;
        dayViews.set(day, view);
      } else {
        door.state = 'expired';
        door.rev = view.rev;
        dayViews.set(day, view);
      }
    }
    doors.push(door);
  }

  // visibilità: campagna accesa, iniziata, e non ancora finita (salvo promozioni ancora valide oltre la mezzanotte)
  const startDay = settings.startDate;
  let visible = settings.enabled;
  if (visible && today < startDay) visible = false;
  if (visible && today > settings.endDate && !doors.some(d => d.state === 'available' || d.state === 'unavailable')) visible = false;

  const nextMidnight = (() => {
    const p = parseYmd(addDaysYmd(today, 1));
    return zonedToUtc(p.y, p.m, p.d, 0, 0, tz);
  })();
  const candidates = [nextMidnight, ...changePoints].filter(d => d > now);
  if (settings.enabled && today < startDay) candidates.push(startOfDay(startDay, tz));
  const nextChange = candidates.length ? new Date(Math.min(...candidates.map(d => d.getTime()))) : null;

  return { visible, today, doors, dayViews, nextChange };
}

/** Risposta pubblica /api/advent/calendar: solo stati, mai i contenuti delle promozioni. */
function publicCalendarPayload({ settings, calendar, now }) {
  const base = {
    serverNow: now.toISOString(),
    timezone: settings.timezone,
    year: settings.year,
    visible: calendar.visible,
    nextChangeAt: calendar.nextChange ? calendar.nextChange.toISOString() : null,
  };
  if (!calendar.visible) return base;
  return {
    ...base,
    title: settings.title,
    tagline: settings.tagline,
    today: calendar.today,
    todayDay: (calendar.doors.find(d => d.isToday) || {}).day || null,
    doors: calendar.doors,
  };
}

/** Firma per capire se il calendario pubblico è cambiato (e va quindi notificato ai client). */
function calendarSignature(payload) {
  const { serverNow, ...rest } = payload;
  return shortHash(rest);
}

module.exports = {
  WEEKDAY_KEYS, weekdayKeyOf, cleanWeekdayClosing,
  DEFAULT_TZ, DEFAULT_SETTINGS, MAX_DOORS, LIMITS, PERCENT_MIN, PERCENT_MAX, ValidationError,
  isValidTimezone, tzParts, parseYmd, parseHm, addDaysYmd, diffDaysYmd, zonedToUtc, startOfDay, todayYmd, hmOf, ymdStr,
  normalizeSettings, settingsToRow, validateSettingsInput, doorCount, dayDate,
  cleanText, cleanImageUrl,
  normalizeBeer, normalizeMenuItem, productKey, productRefOfRow, computePricing, fmtEur,
  promoWindow, parseProductRef, validatePromoInput,
  buildDayView, computeCalendar, publicCalendarPayload, calendarSignature,
};
