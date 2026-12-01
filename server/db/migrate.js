// Версійовані міграції SQLite (ADR 014): файли migrations/NNNN-<вид>-<назва>.sql, таблиця schema_migrations.
//   bun server/db/migrate.js schema|seed|index|data|all   незастосовані міграції цих видів (DB_PATH)
//   bun server/db/migrate.js backup <шлях>                 VACUUM INTO, нічого не мігрує
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KINDS = ['schema', 'seed', 'index', 'data'];
/** Види, що виконуються на старті процесу до listen() і визначають версію для `/ready`. */
export const STARTUP_KINDS = ['schema', 'seed'];

const FILE = /^(\d{4})-(schema|seed|index|data)-[a-z0-9-]+\.sql$/;
const migrationsDir = fileURLToPath(new URL('./migrations', import.meta.url));

const SCHEMA_MIGRATIONS = `CREATE TABLE IF NOT EXISTS schema_migrations (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('schema', 'seed', 'index', 'data')),
  checksum   TEXT NOT NULL CHECK (length(checksum) = 64),
  applied_at TEXT NOT NULL
)`;

/** SHA-256 вмісту після CRLF → LF: інший core.autocrlf не змінює суму. */
export const checksum = (sql) =>
  createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');

/**
 * @param {string} [dir]
 * @returns {{ id: number, name: string, kind: string, sql: string, checksum: string }[]} за зростанням номера
 */
export function loadMigrations(dir = migrationsDir) {
  const migrations = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .map((name) => {
      const match = FILE.exec(name);
      if (!match) throw new Error(`міграція ${name}: очікується NNNN-<вид>-<назва>.sql`);
      const sql = readFileSync(join(dir, name), 'utf8');
      return { id: Number(match[1]), name, kind: match[2], sql, checksum: checksum(sql) };
    })
    .sort((a, b) => a.id - b.id);
  migrations.forEach((m, i) => {
    if (i > 0 && migrations[i - 1].id === m.id) throw new Error(`міграція ${m.id}: номер двічі`);
  });
  return migrations;
}

/** Очікувана версія: найбільший номер серед `schema`/`seed` у коді. */
export const expectedVersion = (migrations = loadMigrations()) =>
  Math.max(0, ...migrations.filter((m) => STARTUP_KINDS.includes(m.kind)).map((m) => m.id));

/** Фактична версія: найбільший застосований номер видів `schema`/`seed`. Лише читає. */
export const appliedVersion = (db) =>
  db
    .query(
      "SELECT coalesce(max(id), 0) AS version FROM schema_migrations WHERE kind IN ('schema', 'seed')",
    )
    .get().version;

/**
 * Застосовує незастосовані міграції видів `kinds` за зростанням номера, кожну в BEGIN IMMEDIATE
 * разом з рядком у schema_migrations. Кидає помилку на змінену контрольну суму, невідомий менший
 * номер у БД і на `index`/`data`, перед якими є незастосовані міграції.
 * @param {import('bun:sqlite').Database} db
 * @param {string[]} kinds
 * @param {{ migrations?: ReturnType<typeof loadMigrations>, now?: () => Date }} [options]
 * @returns {string[]} назви застосованих зараз міграцій
 */
export function migrate(db, kinds, { migrations = loadMigrations(), now = () => new Date() } = {}) {
  db.run(SCHEMA_MIGRATIONS);
  const known = new Map(migrations.map((m) => [m.id, m]));
  const maxKnown = Math.max(0, ...known.keys());
  const applied = new Map(
    db
      .query('SELECT id, checksum FROM schema_migrations')
      .all()
      .map((r) => [r.id, r.checksum]),
  );
  for (const [id, sum] of applied) {
    const m = known.get(id);
    // Більший невідомий номер — старий колір на БД, яку вже змігрував новий (ADR 014).
    if (!m && id < maxKnown) throw new Error(`schema_migrations: міграції ${id} немає в коді`);
    if (m && m.checksum !== sum) throw new Error(`міграція ${m.name}: змінено після застосування`);
  }

  const done = [];
  for (const m of migrations) {
    if (applied.has(m.id) || !kinds.includes(m.kind)) continue;
    if (m.kind === 'index' || m.kind === 'data') {
      const pending = migrations.find((p) => p.id < m.id && !applied.has(p.id));
      if (pending) throw new Error(`міграція ${m.name}: спершу застосуйте ${pending.name}`);
    }
    db.run('BEGIN IMMEDIATE');
    try {
      // Інший процес міг застосувати її, поки ми чекали блокування.
      const row = db.query('SELECT checksum FROM schema_migrations WHERE id = ?').get(m.id);
      if (row && row.checksum !== m.checksum) {
        throw new Error(`міграція ${m.name}: змінено після застосування`);
      }
      if (!row) {
        db.run(m.sql);
        db.query(
          'INSERT INTO schema_migrations (id, name, kind, checksum, applied_at) VALUES (?, ?, ?, ?, ?)',
        ).run(m.id, m.name, m.kind, m.checksum, now().toISOString());
        done.push(m.name);
      }
      db.run('COMMIT');
    } catch (error) {
      if (db.inTransaction) db.run('ROLLBACK');
      error.message = `міграція ${m.name}: ${error.message}`;
      throw error;
    }
    applied.set(m.id, m.checksum);
  }
  return done;
}

if (import.meta.main) {
  const [command, target] = process.argv.slice(2);
  const { mkdirSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const { defaultDbPath } = await import('../main.js');
  const { Database } = await import('bun:sqlite');
  const { openDb } = await import('./index.js');

  const dbPath = process.env.DB_PATH || defaultDbPath();
  // Як server/main.js: каталог створюється лише для шляху за замовчуванням.
  if (!process.env.DB_PATH) mkdirSync(dirname(dbPath), { recursive: true });
  try {
    if (command === 'backup' && target) {
      // Нічого не мігрує; SQLite сам відмовить, якщо файл за шляхом уже існує.
      const db = new Database(dbPath, { readonly: true });
      db.run('PRAGMA busy_timeout = 5000');
      db.run('VACUUM INTO ?', [target]);
      db.close();
      console.log(`backup: ${dbPath} → ${target}`);
    } else if (command === 'all' || KINDS.includes(command)) {
      const kinds = command === 'all' ? KINDS : [command];
      const db = openDb(dbPath, { busyTimeoutMs: 5000, kinds: [] });
      const done = migrate(db, kinds);
      db.close();
      console.log(`migrate ${command}: ${done.length ? done.join(', ') : 'нічого застосовувати'}`);
    } else {
      console.error(
        'Використання: bun server/db/migrate.js schema|seed|index|data|all|backup <шлях>',
      );
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
