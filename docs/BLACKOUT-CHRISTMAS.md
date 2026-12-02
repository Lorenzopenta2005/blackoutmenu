# BLACKOUT CHRISTMAS — Calendario dell'Avvento

Una sorpresa nuova ogni giorno, dal 1° al 24 dicembre 2026 (fuso Europe/Rome).

## Come funziona

- **Il server decide tutto.** L'orologio del telefono del cliente non viene mai usato per sbloccare nulla: le caselle future non esistono nelle risposte pubbliche (nemmeno nascoste nel codice della pagina).
- **Cambio giorno automatico, senza ricaricare.** I clienti con il menu già aperto vedono la nuova casella a mezzanotte: il server avvisa via Socket.IO e, come rete di sicurezza, la pagina si risincronizza da sola all'orario del prossimo cambio e quando torna in primo piano.
- **Dopo il 24 dicembre il calendario sparisce** (resta visibile solo finché una promozione dell'ultimo giorno è ancora valida, per esempio fino alle 02:00 se il pub chiude tardi).
- **Se il calendario si rompe, il menu no.** Ogni errore resta confinato in `public/advent.js`; se l'API non risponde il banner semplicemente non compare.

## Messa online (in quest'ordine)

1. **Database.** Supabase → *SQL Editor* → incolla ed esegui `supabase/advent_calendar.sql`. È idempotente: puoi rilanciarlo senza danni. Crea le due tabelle, i vincoli, la sicurezza (RLS attiva, nessun accesso da `anon`/`authenticated`) e inserisce **solo** la casella 1.
2. *(Consigliato)* Rilancia `supabase/sicurezza.sql`: ora include anche le due tabelle del calendario. Funziona solo con la chiave **service_role** nella variabile `SUPABASE_KEY`.
3. **Deploy del codice** (merge del branch `feature/blackout-christmas` su `menu-unico`, poi deploy come fai di solito). Nessuna nuova variabile d'ambiente; nessuna nuova dipendenza di produzione.
4. **Controllo.** Apri `/api/advent/calendar` (deve rispondere `success: true`) e il pannello admin: in alto c'è la sezione «Calendario dell'Avvento».

> Prima di eseguire l'SQL il sito funziona normalmente e il calendario resta nascosto; il pannello admin mostra un avviso che indica il file da eseguire.

## Da configurare a mano

| Cosa | Dove |
|---|---|
| **Verifica il prodotto della casella 1.** Il seed usa la birra con `id = 74` (BUSH DE NOËL, €6,00 → €3,00). Se nel tuo database le Bush sono più di una, o l'id è diverso, apri la casella 1 nel pannello e scegli quella giusta dal selettore prodotti. | Admin → Calendario → casella 1 |
| Caselle 2–24 | Sono vuote e non pubblicate: nessuna promozione inventata. Compila e pubblica giorno per giorno. |
| Orario di chiusura dopo mezzanotte | Admin → Calendario → *Impostazioni* → «Finiscono alle». Con `00:00` ogni promozione vale fino a mezzanotte. Si può anche impostare per singola casella. |
| Immagini | Si usa quella del prodotto; per le promozioni personalizzate inserisci `/images/…` o un URL https. |

Se la tabella `birre` sta in un altro progetto Supabase (`BIRRE_SUPABASE_URL`), il calendario la legge da lì, come fa già il resto del sito. Le promozioni collegate a una birra salvano solo l'`id` (non c'è una chiave esterna tra due progetti): se la birra viene cancellata la casella risulta «non disponibile» e il pannello lo segnala.

## Pannello admin

`admin-cibo-drink.html` → sezione **Calendario dell'Avvento** (non è un'app separata, usa la stessa password e lo stesso `requireAdmin`).

- 24 caselle con stato: *Mancante, Bozza, Programmata, In corso, Scaduta, Disattivata*; avvisi se il prodotto non è più disponibile o non esiste più.
- Editor: titolo, descrizione, prodotto dal menu (con ricerca), sconto in percentuale o prezzo fisso, promozione personalizzata senza prodotto, etichetta, immagine, termini, orari di inizio/fine (anche dopo mezzanotte), flag alcol, attiva/sospesa, bozza/pubblicata, spostamento su un altro giorno.
- **Il prezzo finale lo calcola il server** in centesimi interi, partendo dal prezzo del menu: non si sovrascrive mai il prezzo originale e il client non può inviare prezzi.
- **Anteprima cliente** della singola casella e di tutto il calendario **in qualsiasi data/ora** (ora di Roma), con o senza bozze. Non salva nulla e non cambia ciò che vedono i clienti.
- **Interruttore di emergenza** «Spegni subito il calendario»: nasconde tutto ai clienti in pochi secondi, senza toccare le promozioni.

## API

Pubbliche (sempre `Cache-Control: no-store`): `GET /api/advent/calendar`, `/api/advent/today`, `/api/advent/day/:giorno`.
Admin (header `X-Admin-Password`): `GET /api/admin/advent`, `GET …/products`, `PUT …/settings`, `PUT …/promotions/:giorno`, `POST …/promotions/:giorno/publish`, `POST …/promotions/:giorno/enabled`, `DELETE …/promotions/:giorno`, `POST …/preview`.
Socket.IO: `advent_aggiornato` (solo stati delle caselle) e `admin_advent_changed` (senza dati).

## Test

```
npm install
npm test
```

56 test automatici (logica, fusi/ora legale, mezzanotte, API, sicurezza, tempo reale su due client, DB lento/non raggiungibile). Usano un finto PostgREST in memoria: non toccano nessun database vero.

## Aspetto

Atmosfera natalizia fatta di forme e colori piatti: verde abete, crema e il rosso del logo del pub (l'unico accento), un festone di bandierine in cima al banner e alla finestra (`public/advent-festone.svg`), una striscia rossa e crema sulla scheda. Stessi font del menu (Oswald e Inter), angoli quasi quadrati; niente sfumature, ombre, neve, scintille o riflessi. Nelle caselle: **rossa** = da aprire adesso, **chiara** = già aperta, **verde** = non ancora, scaduta o vuota. I colori e i font sono variabili in cima a `public/advent.css` (`--adv-*`), indipendenti dalla pagina che ospita il calendario (menu o anteprima admin).

## Animazione d'apertura (GSAP)

Il movimento d'apertura usa [GSAP](https://gsap.com) 3.15 (licenza gratuita «Standard no charge», uso commerciale incluso), salvata in `public/vendor/gsap.min.js` e caricata **solo quando si apre il calendario**: circa 28 KB compressi, niente per chi non lo apre. Il movimento sta in `public/advent-fx.js`: l'anta che si apre verso l'interno con la luce che si accende dentro, e il prezzo che scende da quello pieno a quello scontato.

- Se GSAP non si carica, la connessione è lenta (risparmio dati / 2G) o il telefono chiede meno movimento (`prefers-reduced-motion`), si usa l'animazione di base, già presente in `public/advent.js`: il calendario funziona uguale.
- Il prezzo che «scende» da €6,00 a €3,00 è solo decorazione: gli screen reader leggono subito il prezzo finale.
- Per aggiornare la libreria: sostituisci `public/vendor/gsap.min.js` con la nuova `dist/gsap.min.js` del pacchetto npm `gsap`.

## Limiti noti

- **Il controllo dell'età è solo sul dispositivo** («Hai almeno 18 anni?»): è un avviso di responsabilità, non una verifica. La vendita di alcolici resta gestita al banco, come sempre.
- Le sorprese che riguardano vini con il prezzo scritto nella descrizione non possono avere uno sconto calcolato: si usa una promozione personalizzata.
- Lo sconto vale come *informazione* nel menu: non c'è un carrello o un pagamento online da aggiornare.
- Il broadcast Socket.IO `admin_menu_aggiornato` del pannello cibo/drink invia i dati admin a tutti i client collegati: è un comportamento già presente, lasciato com'è per non cambiare il resto del sito.
