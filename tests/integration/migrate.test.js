import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openCheckedDb, openDb } from '../../server/db/index.js';
import {
  appliedVersion,
  checksum,
  expectedVersion,
  KINDS,
  loadMigrations,
  migrate,
} from '../../server/db/migrate.js';

// ADR 014, «Подальші дії»; spec ci-cd, розд. 5, сценарії 7 і 8, критерій 7.

const fixture = readFileSync(resolve(import.meta.dir, '../fixtures/schema-065d72a.sql'), 'utf8');
const migrateJs = resolve(import.meta.dir, '../../server/db/migrate.js');

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spendwise-migrate-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

const all = (db, sql) => db.query(sql).all();
const ws = (sql) => sql?.replace(/\s+/g, ' ').trim() ?? null;

/** Структура через PRAGMA, не текст CREATE з sqlite_master (ADR 014). */
function structure(db) {
  const objects = all(
    db,
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name",
  );
  return objects.map(({ type, name, tbl_name, sql }) =>
    type === 'table'
      ? {
          type,
          name,
          columns: all(db, `PRAGMA table_info("${name}")`),
          indexes: all(db, `PRAGMA index_list("${name}")`),
          foreignKeys: all(db, `PRAGMA foreign_key_list("${name}")`),
        }
      : {
          type,
          name,
          tbl_name,
          columns: all(db, `PRAGMA index_info("${name}")`),
          // Умова WHERE частинного індексу в PRAGMA не видна; автоіндекси sql не мають.
          where: / WHERE /i.test(ws(sql)) ? ws(sql).replace(/^.* WHERE /i, '') : null,
        },
  );
}

/** Каталог з власними міграціями для тестів runner-а. */
function migrationsDir(files) {
  const path = join(dir, `m-${Math.random().toString(36).slice(2)}`);
  mkdirSync(path);
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(path, name), sql);
  return path;
}

const BASE = {
  '0001-schema-t.sql': 'CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, v TEXT);',
  '0002-seed-t.sql': "INSERT INTO t (v) SELECT 'seed' WHERE NOT EXISTS (SELECT 1 FROM t);",
};

describe('міграції: справжні файли', () => {
  test('файли 0001–0003 за таблицею ADR 014; очікувана версія — 2', () => {
    const migrations = loadMigrations();
    expect(migrations.map((m) => [m.id, m.kind, m.name])).toEqual([
      [1, 'schema', '0001-schema-initial.sql'],
      [2, 'seed', '0002-seed-default-category.sql'],
      [3, 'index', '0003-index-initial.sql'],
    ]);
    expect(expectedVersion(migrations)).toBe(2);
  });

  test('сценарій 7: порожня БД → усі міграції, «Інше» одна, schema_migrations з сумами', () => {
    const db = openDb(join(dir, 'new.db'));
    expect(all(db, 'SELECT id, name, kind, checksum, applied_at FROM schema_migrations')).toEqual(
      loadMigrations().map((m) => ({
        id: m.id,
        name: m.name,
        kind: m.kind,
        checksum: m.checksum,
        applied_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      })),
    );
    expect(all(db, 'SELECT name FROM categories WHERE is_default = 1')).toEqual([{ name: 'Інше' }]);
    expect(appliedVersion(db)).toBe(2);
    db.close();
  });

  test('сценарій 8: БД зі старого schema.sql → та сама структура, дані на місці, без дублів', () => {
    const fresh = openDb(join(dir, 'new.db'));
    const oldPath = join(dir, 'old.db');
    const old = new Database(oldPath);
    old.run(fixture);
    old.run(
      "INSERT INTO categories (name, name_normalized, limit_amount) VALUES ('Їжа', 'їжа', 10)",
    );
    old.run("INSERT INTO expenses (category_id, amount, spent_at) VALUES (2, 5.5, '2026-11-01')");
    old.close();

    const migrated = openDb(oldPath);
    const expected = structure(fresh);
    expect(expected.map((o) => o.name)).toContain('categories_single_default');
    expect(expected.find((o) => o.name === 'categories_single_default').where).toBe(
      'is_default = 1',
    );
    expect(structure(migrated)).toEqual(expected);
    expect(all(migrated, 'SELECT id, name, is_default FROM categories ORDER BY id')).toEqual([
      { id: 1, name: 'Інше', is_default: 1 },
      { id: 2, name: 'Їжа', is_default: 0 },
    ]);
    expect(all(migrated, 'SELECT category_id, amount FROM expenses')).toEqual([
      { category_id: 2, amount: 5.5 },
    ]);
    expect(all(migrated, 'SELECT id FROM schema_migrations ORDER BY id')).toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
    fresh.close();
    migrated.close();
  });

  test('порівняння структури ловить різницю в умові WHERE частинного індексу (самоперевірка)', () => {
    const a = openDb(':memory:');
    const b = openDb(':memory:');
    b.run('DROP INDEX categories_single_default');
    b.run(
      'CREATE UNIQUE INDEX categories_single_default ON categories (is_default) WHERE is_default = 0',
    );
    expect(structure(b)).not.toEqual(structure(a));
    a.close();
    b.close();
  });

  test('старт (openCheckedDb): лише schema і seed, busy_timeout після міграцій — 0', () => {
    const db = openCheckedDb(join(dir, 'start.db'));
    expect(all(db, 'SELECT id FROM schema_migrations ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }]);
    expect(all(db, "SELECT name FROM sqlite_master WHERE name = 'expenses_spent_at'")).toEqual([]);
    expect(db.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 0 });
    db.close();
  });

  test('повторний старт нічого не застосовує', () => {
    const path = join(dir, 'again.db');
    openDb(path).close();
    const db = openDb(path, { kinds: [] });
    expect(migrate(db, KINDS)).toEqual([]);
    db.close();
  });
});

describe('міграції: правила runner-а', () => {
  test('контрольна сума: CRLF дає ту саму суму, що LF', () => {
    const lf = 'CREATE TABLE x (id INTEGER);\n-- коментар\n';
    expect(checksum(lf.replaceAll('\n', '\r\n'))).toBe(checksum(lf));
    expect(checksum(lf)).toMatch(/^[0-9a-f]{64}$/);
  });

  test('файл з CRLF після застосування з LF — не помилка', () => {
    const db = openDb(':memory:', { kinds: [] });
    migrate(db, KINDS, { migrations: loadMigrations(migrationsDir(BASE)) });
    const crlf = Object.fromEntries(
      Object.entries(BASE).map(([n, s]) => [n, `${s}\n`.replaceAll('\n', '\r\n')]),
    );
    const lf = Object.fromEntries(Object.entries(BASE).map(([n, s]) => [n, `${s}\n`]));
    const db2 = openDb(':memory:', { kinds: [] });
    migrate(db2, KINDS, { migrations: loadMigrations(migrationsDir(lf)) });
    expect(migrate(db2, KINDS, { migrations: loadMigrations(migrationsDir(crlf)) })).toEqual([]);
    db.close();
    db2.close();
  });

  test('змінена застосована міграція → помилка', () => {
    const db = openDb(':memory:', { kinds: [] });
    migrate(db, KINDS, { migrations: loadMigrations(migrationsDir(BASE)) });
    const changed = { ...BASE, '0002-seed-t.sql': "INSERT INTO t (v) VALUES ('інше');" };
    expect(() =>
      migrate(db, KINDS, { migrations: loadMigrations(migrationsDir(changed)) }),
    ).toThrow(/0002-seed-t\.sql: змінено після застосування/);
    db.close();
  });

  test('помилка посеред міграції → жодних змін, рядка в schema_migrations немає', () => {
    const db = openDb(':memory:', { kinds: [] });
    const broken = {
      ...BASE,
      '0003-schema-broken.sql': 'CREATE TABLE half (id INTEGER);\nINSERT INTO missing VALUES (1);',
    };
    expect(() => migrate(db, KINDS, { migrations: loadMigrations(migrationsDir(broken)) })).toThrow(
      /0003-schema-broken\.sql: no such table: missing/,
    );
    expect(all(db, "SELECT name FROM sqlite_master WHERE name = 'half'")).toEqual([]);
    expect(all(db, 'SELECT id FROM schema_migrations ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }]);
    expect(db.inTransaction).toBe(false);
    db.close();
  });

  test('невідомий більший номер у БД ігнорується, менший → помилка', () => {
    const db = openDb(':memory:', { kinds: [] });
    const migrations = loadMigrations(migrationsDir(BASE));
    migrate(db, KINDS, { migrations });
    const insert = db.query(
      "INSERT INTO schema_migrations VALUES (?, 'x.sql', 'schema', ?, '2026-12-01T00:00:00.000Z')",
    );
    insert.run(9, 'a'.repeat(64));
    expect(migrate(db, KINDS, { migrations })).toEqual([]);
    expect(appliedVersion(db)).toBe(9);

    const gap = loadMigrations(migrationsDir({ ...BASE, '0010-schema-later.sql': 'SELECT 1;' }));
    // Тепер 9 менший за найбільший відомий (10) і його немає в коді.
    expect(() => migrate(db, KINDS, { migrations: gap })).toThrow(/міграції 9 немає в коді/);
    db.close();
  });

  test('міграція виду data: лише окремим кроком і після всіх менших номерів', () => {
    const files = {
      ...BASE,
      '0003-index-t.sql': 'CREATE INDEX IF NOT EXISTS t_v ON t (v);',
      '0004-data-upper.sql': 'UPDATE t SET v = upper(v);',
    };
    const migrations = loadMigrations(migrationsDir(files));
    const db = openDb(':memory:', { kinds: [] });

    expect(migrate(db, ['schema', 'seed'], { migrations })).toEqual([
      '0001-schema-t.sql',
      '0002-seed-t.sql',
    ]);
    expect(expectedVersion(migrations)).toBe(2);
    expect(() => migrate(db, ['data'], { migrations })).toThrow(
      /0004-data-upper\.sql: спершу застосуйте 0003-index-t\.sql/,
    );
    expect(all(db, 'SELECT v FROM t')).toEqual([{ v: 'seed' }]);

    expect(migrate(db, ['index'], { migrations })).toEqual(['0003-index-t.sql']);
    expect(migrate(db, ['data'], { migrations })).toEqual(['0004-data-upper.sql']);
    expect(all(db, 'SELECT v FROM t')).toEqual([{ v: 'SEED' }]);
    // Незастосованих немає → нічого не робить.
    expect(migrate(db, ['data'], { migrations })).toEqual([]);
    db.close();
  });

  test('назва файла не за форматом → помилка', () => {
    expect(() => loadMigrations(migrationsDir({ '0001-table-x.sql': 'SELECT 1;' }))).toThrow(
      /NNNN-<вид>-<назва>/,
    );
  });
});

describe('CLI server/db/migrate.js', () => {
  const run = (...args) => {
    const result = Bun.spawnSync([process.execPath, migrateJs, ...args], {
      env: { ...process.env, DB_PATH: join(dir, 'cli.db') },
    });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };

  test('schema → index → all → backup', () => {
    expect(run('schema')).toMatchObject({
      code: 0,
      out: 'migrate schema: 0001-schema-initial.sql\n',
    });
    // index до seed не застосовується.
    expect(run('index')).toMatchObject({
      code: 1,
      err: expect.stringContaining('спершу застосуйте'),
    });
    expect(run('all').out).toBe(
      'migrate all: 0002-seed-default-category.sql, 0003-index-initial.sql\n',
    );
    expect(run('data').out).toBe('migrate data: нічого застосовувати\n');

    const backup = join(dir, 'backup.db');
    expect(run('backup', backup).code).toBe(0);
    const copy = new Database(backup, { readonly: true });
    expect(all(copy, 'SELECT count(*) AS n FROM schema_migrations')).toEqual([{ n: 3 }]);
    copy.close();
    // Файл уже існує → помилка, нічого не перезаписано.
    expect(run('backup', backup).code).toBe(1);
  });

  test('невідома команда → код 2 і підказка', () => {
    expect(run('down')).toMatchObject({ code: 2, err: expect.stringContaining('Використання') });
  });
});
