'use strict';
// Mini PostgREST in memoria, quanto basta per far girare il VERO server.js con il VERO supabase-js
// senza un database reale. Supporta le query usate dal progetto: select/eq/in/order/limit, insert, upsert, update, delete.
// NON è Supabase: serve solo ai test (nessun dato di produzione, nessuna rete).
const http = require('http');
const crypto = require('crypto');

function createMock({ seed = {} } = {}) {
  const tables = {
    menu_generale: [], birre: [], spine: [],
    advent_calendar_settings: [], advent_calendar_promotions: [],
    ...Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map(r => ({ ...r }))])),
  };
  const serial = {};
  const log = [];     // richieste ricevute (per i test)

  // vincoli minimi dell'ex migrazione SQL, per verificare che il server non dipenda da dati incoerenti
  const unique = { advent_calendar_promotions: [['campaign_year', 'calendar_day']], advent_calendar_settings: [['id']] };
  const pk = { menu_generale: 'id', birre: 'id', spine: 'numero_spina', advent_calendar_promotions: 'id', advent_calendar_settings: 'id' };

  function withDefaults(table, row) {
    const r = { ...row };
    if (table === 'advent_calendar_promotions') {
      r.id = r.id || crypto.randomUUID();
      Object.assign(r, {
        menu_item_id: null, beer_id: null, title: '', description: null, badge_text: null, discount_type: 'none', discount_value: null,
        custom_image_url: null, terms: null, is_alcohol: false, starts_at: null, expires_at: null, status: 'draft', enabled: true,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...r,
      });
    } else if ((table === 'menu_generale' || table === 'birre') && r.id === undefined) {
      serial[table] = (serial[table] || Math.max(0, ...tables[table].map(x => x.id))) + 1;
      r.id = serial[table];
    }
    return r;
  }

  const err = (res, status, code, message) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code, message, details: null, hint: null }));
  };

  function parseFilters(params) {
    const filters = [];
    for (const [key, val] of params) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(key)) continue;
      const m = /^(eq|neq|in|is|gt|gte|lt|lte)\.(.*)$/.exec(val);
      if (!m) continue;
      filters.push({ col: key, op: m[1], val: m[2] });
    }
    return filters;
  }
  const loose = (a, b) => String(a) === String(b);
  function matches(row, f) {
    const v = row[f.col];
    switch (f.op) {
      case 'eq': return loose(v, f.val);
      case 'neq': return !loose(v, f.val);
      case 'in': return f.val.replace(/^\(|\)$/g, '').split(',').map(s => s.replace(/^"|"$/g, '')).some(x => loose(v, x));
      case 'is': return f.val === 'null' ? v === null || v === undefined : String(v) === f.val;
      case 'gt': return v > f.val; case 'gte': return v >= f.val; case 'lt': return v < f.val; case 'lte': return v <= f.val;
    }
    return true;
  }
  function pickColumns(rows, select) {
    if (!select || select === '*') return rows;
    const cols = select.split(',').map(s => s.trim()).filter(Boolean);
    return rows.map(r => Object.fromEntries(cols.map(c => [c, r[c]])));
  }
  function conflicts(table, row, ignoreIdx = -1) {
    return (unique[table] || []).some(cols => tables[table].some((x, i) => i !== ignoreIdx && cols.every(c => loose(x[c], row[c]))));
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const m = /^\/rest\/v1\/([a-z_]+)$/.exec(url.pathname);
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => setTimeout(() => {
      if (!m) { res.writeHead(404); return res.end('{}'); }
      const table = m[1];
      const prefer = String(req.headers.prefer || '');
      const wantsOne = /vnd\.pgrst\.object/.test(String(req.headers.accept || ''));
      const wantRep = /return=representation/.test(prefer);
      let body = null;
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null; } catch { return err(res, 400, 'PGRST102', 'invalid json'); }
      log.push({ method: req.method, table, query: url.search });
      if (!tables[table]) return err(res, 404, 'PGRST205', `Could not find the table 'public.${table}' in the schema cache`);

      const filters = parseFilters(url.searchParams);
      const finish = (status, rows) => {
        const out = pickColumns(rows, url.searchParams.get('select'));
        if (wantsOne) {
          if (out.length !== 1) return err(res, 406, 'PGRST116', 'JSON object requested, multiple (or no) rows returned');
          res.writeHead(status, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(out[0]));
        }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      };

      if (req.method === 'GET') {
        let rows = tables[table].filter(r => filters.every(f => matches(r, f)));
        const order = url.searchParams.get('order');
        if (order) {
          const keys = order.split(',').map(s => { const [c, d] = s.split('.'); return { c, desc: d === 'desc' }; });
          rows = [...rows].sort((a, b) => { for (const k of keys) { if (a[k.c] < b[k.c]) return k.desc ? 1 : -1; if (a[k.c] > b[k.c]) return k.desc ? -1 : 1; } return 0; });
        }
        const limit = parseInt(url.searchParams.get('limit'), 10);
        if (limit) rows = rows.slice(0, limit);
        return finish(200, rows.map(r => ({ ...r })));
      }

      if (req.method === 'POST') {
        const list = (Array.isArray(body) ? body : [body]).map(r => withDefaults(table, r));
        const upsert = /resolution=merge-duplicates/.test(prefer);
        const ignoreDup = /resolution=ignore-duplicates/.test(prefer);
        const onConflict = (url.searchParams.get('on_conflict') || pk[table] || 'id').split(',');
        const saved = [];
        for (const row of list) {
          const idx = tables[table].findIndex(x => onConflict.every(c => loose(x[c], row[c])));
          if (ignoreDup && idx >= 0) continue;                       // ON CONFLICT DO NOTHING: la riga esistente resta com'è
          if (upsert && idx >= 0) { tables[table][idx] = { ...tables[table][idx], ...row, updated_at: new Date().toISOString() }; saved.push(tables[table][idx]); continue; }
          if (conflicts(table, row)) return err(res, 409, '23505', `duplicate key value violates unique constraint on ${table}`);
          if (idx >= 0 && !upsert) return err(res, 409, '23505', 'duplicate key');
          tables[table].push(row); saved.push(row);
        }
        return wantRep ? finish(201, saved.map(r => ({ ...r }))) : (res.writeHead(201), res.end());
      }

      if (req.method === 'PATCH') {
        const hit = [];
        tables[table].forEach((r, i) => { if (filters.every(f => matches(r, f))) hit.push(i); });
        for (const i of hit) {
          const next = { ...tables[table][i], ...body, updated_at: new Date().toISOString() };
          if (conflicts(table, next, i)) return err(res, 409, '23505', `duplicate key value violates unique constraint on ${table}`);
          tables[table][i] = next;
        }
        return wantRep ? finish(200, hit.map(i => ({ ...tables[table][i] }))) : (res.writeHead(204), res.end());
      }

      if (req.method === 'DELETE') {
        const gone = tables[table].filter(r => filters.every(f => matches(r, f)));
        tables[table] = tables[table].filter(r => !gone.includes(r)); api.tables = tables;
        return wantRep ? finish(200, gone) : (res.writeHead(204), res.end());
      }
      res.writeHead(405); res.end();
    }, api.delay));
  });

  const api = {
    delay: 0,        // ms di ritardo su ogni risposta (database lento)
    tables, log,
    listen: () => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }),
    dropTable: name => { delete tables[name]; },
  };
  return api;
}

module.exports = { createMock };
