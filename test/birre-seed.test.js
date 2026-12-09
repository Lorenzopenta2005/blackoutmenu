'use strict';
// Il riavvio del server (ogni deploy) non deve cancellare le modifiche fatte dal pannello admin alle birre.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('./helpers/dev-stack');

test('riavvio del server: prezzi e disponibilità modificati dall\'admin restano; le birre mancanti del seed vengono aggiunte', async t => {
  // Paulaner Urtyp (id 1): nel codice costa 3,00 / 4,50, ma l'admin l'ha portata a 3,50 / 5,00 e l'ha messa non disponibile
  const modificata = {
    id: 1, formato: 'spina', nome: 'URTYP', birrificio: 'PAULANER', tipologia: 'Helles', gradazione_alcolica: 5.5,
    prezzo_piccola: 3.5, prezzo_media: 5.0, prezzo_unico: null, disponibile: false, analcolico: false, gluten_free: false,
  };
  const stack = await startStack({ birre: [modificata] });
  t.after(() => stack.stop());
  const birre = stack.mock.tables.birre;
  const urtyp = birre.find(b => b.id === 1);
  assert.equal(urtyp.prezzo_piccola, 3.5);
  assert.equal(urtyp.prezzo_media, 5.0);
  assert.equal(urtyp.disponibile, false);
  assert.ok(birre.find(b => b.id === 2), 'una birra del seed che mancava nel database viene aggiunta');
  assert.ok(birre.length > 20, 'il seed completo è presente');
});
