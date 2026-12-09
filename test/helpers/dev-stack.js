'use strict';
// Avvia il VERO server.js contro il mini PostgREST di test (nessun Supabase reale, nessun dato di produzione).
const { spawn } = require('child_process');
const path = require('path');
const { createMock } = require('./mock-postgrest');
const { BIRRE, MENU, SEED_PROMO_1, ADMIN_PW } = require('./harness');

async function startStack({ port = 0, withAdvent = true, birre = BIRRE, promos = [SEED_PROMO_1] } = {}) {
  const mock = createMock({
    seed: {
      birre, menu_generale: MENU,
      advent_calendar_settings: withAdvent ? [{ id: 1 }] : [],
      advent_calendar_promotions: withAdvent ? promos : [],
    },
  });
  if (!withAdvent) { mock.dropTable('advent_calendar_settings'); mock.dropTable('advent_calendar_promotions'); }
  const dbPort = await mock.listen();
  const appPort = port || 3400 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'server.js')], {
    env: { ...process.env, PORT: String(appPort), ADMIN_PASSWORD: ADMIN_PW, ADMIN_SECRET_PATH: 'pannello-test', SUPABASE_URL: `http://127.0.0.1:${dbPort}`, SUPABASE_KEY: 'test-key' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', d => { out += d; if (process.env.TEST_VERBOSE) process.stdout.write(d); });
  child.stderr.on('data', d => { out += d; if (process.env.TEST_VERBOSE) process.stderr.write(d); });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server.js non è partito entro 20s:\n' + out)), 20000);
    const iv = setInterval(() => { if (/Server avviato/.test(out)) { clearTimeout(t); clearInterval(iv); resolve(); } }, 50);
    child.on('exit', code => { clearTimeout(t); clearInterval(iv); reject(new Error('server.js è uscito con codice ' + code + ':\n' + out)); });
  });
  return {
    url: `http://127.0.0.1:${appPort}`, adminPath: '/pannello-test', mock, output: () => out, password: ADMIN_PW,
    stop: async () => { child.removeAllListeners('exit'); child.kill('SIGTERM'); await mock.close(); },
  };
}
module.exports = { startStack };

if (require.main === module) {
  startStack({ port: Number(process.env.PORT) || 3456, promos: process.env.PROMO_DAY ? [{ ...SEED_PROMO_1, id: 'p-test', calendar_day: Number(process.env.PROMO_DAY) }] : [SEED_PROMO_1] }).then(s => { console.log('PRONTO ' + s.url + s.adminPath); }).catch(e => { console.error(e.message); process.exit(1); });
}
