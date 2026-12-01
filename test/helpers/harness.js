'use strict';
// Monta advent.js (vero codice) su un piccolo Express + Socket.IO, con supabase-js vero che parla
// con il mini PostgREST di test e con un orologio controllabile. Nessun dato di produzione.
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { createClient } = require('@supabase/supabase-js');
const { createMock } = require('./mock-postgrest');
const setupAdvent = require('../../advent');
const core = require('../../advent-core');

const ADMIN_PW = 'password-di-test-molto-lunga';

const BIRRE = [
  { id: 74, formato: 'lattina', nome: 'BUSH DE NOËL', birrificio: 'DUBUISSON', tipologia: 'Belgian Strong Ale', gradazione_alcolica: 12.0, prezzo_piccola: null, prezzo_media: null, prezzo_unico: 6.0, disponibile: true, gluten_free: false, analcolico: false, immagine_url: '/images/noel.png' },
  { id: 2, formato: 'spina', nome: 'RAPID', birrificio: 'BREWORT', tipologia: 'Lager', gradazione_alcolica: 5.3, prezzo_piccola: 3.5, prezzo_media: 5.0, prezzo_unico: null, disponibile: true, gluten_free: false, analcolico: false, immagine_url: '/images/viennalager.png' },
  { id: 63, formato: 'lattina', nome: 'CA**O GUARDI', birrificio: 'BREWFIST', tipologia: 'Blond Ale', gradazione_alcolica: 0, prezzo_unico: 6.0, disponibile: true, gluten_free: false, analcolico: true, immagine_url: null },
];
const MENU = [
  { id: 1, name: 'SMASH BURGER', description: 'Pane, manzo, cheddar', price: 9.5, macro_category: 'Cucina', sub_category: 'Hamburger', available: true, immagine_url: '/images/smash.png' },
  { id: 2, name: 'NEGRONI', description: 'Gin, Campari, Vermouth', price: 8, macro_category: 'Drink', sub_category: 'Cocktail list', available: true, immagine_url: null },
];

const SEED_PROMO_1 = {
  id: '11111111-1111-1111-1111-111111111111', campaign_year: 2026, calendar_day: 1, beer_id: 74, menu_item_id: null,
  title: 'La prima sorpresa del Blackout.', description: 'Oggi la Bush è a metà prezzo.', badge_text: null,
  discount_type: 'percent', discount_value: 50, custom_image_url: null, terms: 'Promozione valida il 1° dicembre.',
  is_alcohol: true, starts_at: null, expires_at: null, status: 'published', enabled: true,
};

async function startApp({ now = '2026-12-01T19:47:00+01:00', withSeed = true, tables = {} } = {}) {
  const clock = { t: new Date(now) };
  const mock = createMock({
    seed: {
      birre: BIRRE, menu_generale: MENU,
      advent_calendar_settings: withSeed ? [{ id: 1 }] : [],
      advent_calendar_promotions: withSeed ? [SEED_PROMO_1] : [],
      ...tables,
    },
  });
  if (withSeed === 'no-tables') { mock.dropTable('advent_calendar_settings'); mock.dropTable('advent_calendar_promotions'); }
  const port = await mock.listen();
  const supabase = createClient(`http://127.0.0.1:${port}`, 'test-key', { auth: { persistSession: false }, realtime: { params: { eventsPerSecond: 1 } } });

  const app = express();
  app.use(express.json({ limit: '50kb' }));
  const httpServer = http.createServer(app);
  const io = new Server(httpServer);
  const silent = { info() {}, warn() {}, error() {} };
  const requireAdmin = (req, res, next) => (req.headers['x-admin-password'] === ADMIN_PW ? next() : res.status(401).json({ success: false, message: 'Password non valida' }));
  const advent = setupAdvent({ app, io, supabase, supabaseBirre: supabase, requireAdmin, logger: process.env.TEST_VERBOSE ? console : silent, now: () => new Date(clock.t), tickMs: 3600e3 });
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, message: err.message }));
  await advent.ready;
  await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${httpServer.address().port}`;

  const call = async (method, path, body, { admin = false, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(admin ? { 'X-Admin-Password': ADMIN_PW } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { /* corpo vuoto */ }
    return { status: res.status, body: json, headers: res.headers };
  };
  return {
    base, clock, mock, io, advent, call, ADMIN_PW,
    setNow: iso => { clock.t = new Date(iso); advent.invalidate(); },
    close: async () => { advent.stop(); await new Promise(r => io.close(r)); await mock.close(); },
  };
}

module.exports = { startApp, ADMIN_PW, core, SEED_PROMO_1, BIRRE, MENU };
