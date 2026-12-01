-- Структура (ADR 014): таблиці й індекс цілісності categories_single_default.
-- Перенесено з schema.sql (065d72a) без змін в інструкціях; IF NOT EXISTS — щоб БД, створена
-- старим schema.sql, лише записала цю міграцію в schema_migrations.
-- Пов'язано: spec.md (розд. 3), ADR 001 (гроші), ADR 002 (назви категорій).
-- PRAGMA foreign_keys = ON сюди не входить: прагма діє на з'єднання, її виконує server/db/index.js.

CREATE TABLE IF NOT EXISTS categories (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT    NOT NULL,              -- trim() + NFC, як ввів користувач
  name_normalized TEXT    NOT NULL UNIQUE,       -- trim().normalize('NFC').toLocaleLowerCase('uk'), ADR 002
  limit_amount    REAL    CHECK (limit_amount IS NULL OR limit_amount > 0),
  is_default      INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  CHECK (is_default = 0 OR limit_amount IS NULL) -- «Інше» без ліміту
);

-- Не більше однієї системної категорії
CREATE UNIQUE INDEX IF NOT EXISTS categories_single_default
  ON categories (is_default) WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS expenses (
  id          INTEGER  PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER  NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
  amount      REAL     NOT NULL CHECK (amount > 0), -- округлено до 2 знаків, ADR 001
  description TEXT     NOT NULL DEFAULT '',
  spent_at    TEXT     NOT NULL
              CHECK (spent_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP -- UTC
);

-- Ключі ідемпотентності POST (ADR 010, db.md «Таблиця ключів ідемпотентності»)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  initiator    TEXT NOT NULL,           -- користувач з X-User (spec, розд. 3)
  key          TEXT NOT NULL,           -- Idempotency-Key, 1–128 символів [A-Za-z0-9._:-]
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),   -- SHA-256 методу, шляху й тіла
  result       TEXT NOT NULL CHECK (json_valid(result)),          -- знімок результату транзакції
  created_at   TEXT NOT NULL,           -- лише now().toISOString(): UTC з 'Z'; порівнюється як рядок
  PRIMARY KEY (initiator, key)
) WITHOUT ROWID;
