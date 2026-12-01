import { Database } from 'bun:sqlite';
import { KINDS, migrate, STARTUP_KINDS } from './migrate.js';

/**
 * Відкриває з'єднання з SQLite (ADR 008, ADR 014): `foreign_keys`, `busy_timeout`, міграції видів `kinds`.
 * Застосовані міграції не виконуються вдруге, тож повторне відкриття тієї ж БД нічого не дублює.
 * За замовчуванням — усі чотири види, щоб схема в тестах збігалася з робочою.
 * @param {string} path шлях до файла БД або `:memory:`
 * @param {{ busyTimeoutMs?: number, kinds?: string[] }} [options] ADR 010: `0`, чекання лише через ретраї
 * @returns {Database}
 */
export function openDb(path, { busyTimeoutMs = 0, kinds = KINDS } = {}) {
  const db = new Database(path, { create: true, strict: true });
  try {
    // Прагми діють лише на поточне з'єднання, тому виконуються для кожного.
    db.run('PRAGMA foreign_keys = ON');
    db.run(`PRAGMA busy_timeout = ${Math.trunc(Number(busyTimeoutMs))}`);
    migrate(db, kinds);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * Перевірка БД на старті (ADR 008, ADR 014): відкрити файл, застосувати `schema` і `seed`
 * з `busy_timeout = 5000` (до listen() чекання нікого не блокує), повернути `0` (ADR 010),
 * `PRAGMA foreign_keys = 1`, «Інше» рівно одна. Кидає помилку, процес не завершує.
 * @param {string} path
 * @returns {Database} відкрите й перевірене з'єднання
 */
export function openCheckedDb(path) {
  // SQLITE_CANTOPEN, SQLITE_NOTADB, помилка міграції
  const db = openDb(path, { busyTimeoutMs: 5000, kinds: STARTUP_KINDS });
  try {
    db.run('PRAGMA busy_timeout = 0');
    verifyDb(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** Кроки 3–4 перевірки старту на вже відкритому з'єднанні. @param {Database} db */
export function verifyDb(db) {
  const { foreign_keys } = db.query('PRAGMA foreign_keys').get();
  if (foreign_keys !== 1) throw new Error(`PRAGMA foreign_keys = ${foreign_keys}, очікується 1`);
  const defaults = db.query('SELECT id FROM categories WHERE is_default = 1').all();
  if (defaults.length !== 1) {
    throw new Error(`категорій «Інше»: ${defaults.length}, очікується рівно одна`);
  }
}
