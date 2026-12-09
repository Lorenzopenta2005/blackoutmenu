-- ============================================================
-- BlackOut Pub — BLACKOUT CHRISTMAS · Calendario dell'Avvento
-- Esegui nell'SQL Editor di Supabase del progetto che contiene `menu_generale`.
--
-- ✔ Non cancella e non modifica nessun dato esistente del menu.
-- ✔ Si può rieseguire senza danni: crea solo ciò che manca e non duplica il seed.
-- ✔ Prima del deploy del codice: se questo script non è stato eseguito il menu funziona
--   normalmente e il calendario resta semplicemente nascosto.
-- ============================================================

-- ── Impostazioni della campagna (una sola riga) ─────────────
CREATE TABLE IF NOT EXISTS advent_calendar_settings (
  id                        SMALLINT    PRIMARY KEY DEFAULT 1,
  enabled                   BOOLEAN     NOT NULL DEFAULT TRUE,           -- interruttore di emergenza
  year                      INTEGER     NOT NULL DEFAULT 2026,
  start_date                DATE        NOT NULL DEFAULT DATE '2026-12-01',
  end_date                  DATE        NOT NULL DEFAULT DATE '2026-12-24',
  timezone                  TEXT        NOT NULL DEFAULT 'Europe/Rome',
  title                     TEXT        NOT NULL DEFAULT 'BLACKOUT CHRISTMAS',
  tagline                   TEXT        NOT NULL DEFAULT 'Una sorpresa nuova ogni giorno.',
  default_start_time        TIME        NOT NULL DEFAULT TIME '00:00',   -- da quando vale una sorpresa
  default_closing_time      TIME        NOT NULL DEFAULT TIME '00:00',   -- fino a quando vale...
  default_closing_next_day  BOOLEAN     NOT NULL DEFAULT TRUE,           -- ...(00:00 del giorno dopo = mezzanotte)
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT advent_settings_single_row CHECK (id = 1),
  CONSTRAINT advent_settings_year_range CHECK (year BETWEEN 2000 AND 2100),
  CONSTRAINT advent_settings_dates_order CHECK (end_date >= start_date AND end_date - start_date <= 23),
  CONSTRAINT advent_settings_title_len CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
  CONSTRAINT advent_settings_tagline_len CHECK (char_length(btrim(tagline)) BETWEEN 1 AND 100)
);

-- Orari di chiusura diversi per giorno della settimana (le sorprese finiscono alla chiusura del pub).
-- Aggiunta una sola volta: venerdì e sabato alle 03:00; gli altri giorni valgono "default_closing_time".
ALTER TABLE advent_calendar_settings
  ADD COLUMN IF NOT EXISTS weekday_closing JSONB NOT NULL DEFAULT '{"fri":"03:00","sat":"03:00"}'::jsonb;

INSERT INTO advent_calendar_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ── Promozioni: una per casella (giorno) di ogni anno ───────
CREATE TABLE IF NOT EXISTS advent_calendar_promotions (
  id             UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_year  INTEGER      NOT NULL,
  calendar_day   SMALLINT     NOT NULL,                       -- numero della casella: 1 = primo giorno
  -- Prodotto collegato (facoltativo). Le voci cibo/drink stanno in menu_generale (chiave esterna);
  -- le birre stanno nella tabella `birre`, che può vivere in un altro progetto Supabase:
  -- per questo beer_id è un semplice numero, verificato dal server a ogni salvataggio.
  menu_item_id   BIGINT       REFERENCES menu_generale (id) ON DELETE SET NULL,
  beer_id        INTEGER,
  title          TEXT         NOT NULL DEFAULT '',
  description    TEXT,
  badge_text     TEXT,                                         -- etichetta libera, es. "2x1"
  discount_type  TEXT         NOT NULL DEFAULT 'none',
  discount_value NUMERIC(6,2),
  custom_image_url TEXT,
  terms          TEXT,
  is_alcohol     BOOLEAN      NOT NULL DEFAULT FALSE,
  starts_at      TIMESTAMPTZ,                                  -- NULL = orario di default della campagna
  expires_at     TIMESTAMPTZ,
  status         TEXT         NOT NULL DEFAULT 'draft',
  enabled        BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

  CONSTRAINT advent_promo_unique_day UNIQUE (campaign_year, calendar_day),
  CONSTRAINT advent_promo_year_range CHECK (campaign_year BETWEEN 2000 AND 2100),
  CONSTRAINT advent_promo_day_range  CHECK (calendar_day BETWEEN 1 AND 24),
  CONSTRAINT advent_promo_one_product CHECK (menu_item_id IS NULL OR beer_id IS NULL),
  CONSTRAINT advent_promo_status CHECK (status IN ('draft', 'published')),
  CONSTRAINT advent_promo_title_len CHECK (char_length(title) <= 80),
  CONSTRAINT advent_promo_title_published CHECK (status = 'draft' OR char_length(btrim(title)) > 0),
  CONSTRAINT advent_promo_desc_len CHECK (description IS NULL OR char_length(description) <= 400),
  CONSTRAINT advent_promo_badge_len CHECK (badge_text IS NULL OR char_length(badge_text) <= 24),
  CONSTRAINT advent_promo_terms_len CHECK (terms IS NULL OR char_length(terms) <= 600),
  CONSTRAINT advent_promo_image_safe CHECK (custom_image_url IS NULL OR custom_image_url ~ '^(/[A-Za-z0-9_./%-]+|https://[^[:space:]<>"'']+)$'),
  CONSTRAINT advent_promo_discount_type CHECK (discount_type IN ('none', 'percent', 'fixed_price')),
  CONSTRAINT advent_promo_discount_value CHECK (
       (discount_type = 'none'        AND discount_value IS NULL)
    OR (discount_type = 'percent'     AND discount_value BETWEEN 1 AND 90)
    OR (discount_type = 'fixed_price' AND discount_value >= 0 AND discount_value < 1000)
  ),
  CONSTRAINT advent_promo_discount_needs_product CHECK (
    discount_type = 'none' OR menu_item_id IS NOT NULL OR beer_id IS NOT NULL
  ),
  CONSTRAINT advent_promo_window_order CHECK (starts_at IS NULL OR expires_at IS NULL OR expires_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_advent_promo_year_status ON advent_calendar_promotions (campaign_year, status, enabled);
CREATE INDEX IF NOT EXISTS idx_advent_promo_menu_item   ON advent_calendar_promotions (menu_item_id) WHERE menu_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_advent_promo_beer        ON advent_calendar_promotions (beer_id)      WHERE beer_id IS NOT NULL;

-- updated_at automatico
CREATE OR REPLACE FUNCTION advent_set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_advent_promo_updated  ON advent_calendar_promotions;
CREATE TRIGGER trg_advent_promo_updated  BEFORE UPDATE ON advent_calendar_promotions
  FOR EACH ROW EXECUTE FUNCTION advent_set_updated_at();
DROP TRIGGER IF EXISTS trg_advent_settings_updated ON advent_calendar_settings;
CREATE TRIGGER trg_advent_settings_updated BEFORE UPDATE ON advent_calendar_settings
  FOR EACH ROW EXECUTE FUNCTION advent_set_updated_at();

-- ── Sicurezza ───────────────────────────────────────────────
-- Come per le altre tabelle (vedi sicurezza.sql): RLS attivo e nessuna policy = nessun accesso
-- con la chiave anon/publishable. Solo il server (service_role/secret, che bypassa RLS) legge e scrive.
-- Così le promozioni future o in bozza non si possono leggere nemmeno chiamando Supabase direttamente.
ALTER TABLE advent_calendar_settings   ENABLE ROW LEVEL SECURITY;
ALTER TABLE advent_calendar_promotions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE advent_calendar_settings   FROM anon, authenticated;
REVOKE ALL ON TABLE advent_calendar_promotions FROM anon, authenticated;

-- ── Realtime (facoltativo: avvisa il server se modifichi le righe dalla dashboard Supabase) ──
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'advent_calendar_promotions') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE advent_calendar_promotions;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'advent_calendar_settings') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE advent_calendar_settings;
    END IF;
  END IF;
END $$;

-- ── Seed: SOLO la casella del 1° dicembre 2026 ──────────────
-- Birra Bush = "BUSH DE NOËL" (Dubuisson, lattina), id 74 nella tabella `birre`.
-- Prezzo, foto e nome vengono sempre letti dal menu: lo sconto del 50% è calcolato al momento,
-- il prezzo originale non viene mai modificato. Se esiste un'altra Bush, cambia il prodotto dal pannello admin.
-- Le caselle dal 2 al 24 restano volutamente vuote: le configuri tu dall'admin.
INSERT INTO advent_calendar_promotions
  (campaign_year, calendar_day, beer_id, title, description, discount_type, discount_value, terms, is_alcohol, status, enabled)
VALUES
  (2026, 1, 74,
   'La prima sorpresa del Blackout.',
   'Oggi la Bush è a metà prezzo.',
   'percent', 50,
   'Promozione valida il 1° dicembre. Riservata ai maggiorenni. Bevi responsabilmente.',
   TRUE, 'published', TRUE)
ON CONFLICT (campaign_year, calendar_day) DO NOTHING;
