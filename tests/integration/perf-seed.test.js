import { Database } from 'bun:sqlite';
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DELETE_POOL,
  KEY_WINDOW_MS,
  LEVELS,
  logicalChecksum,
  PUT_POOL,
  seedDb,
  shiftKeys,
} from '../../perf/seed.js';
import { createApp } from '../../server/app.js';
import { openDb, verifyDb } from '../../server/db/index.js';
import { appliedVersion, expectedVersion } from '../../server/db/migrate.js';
import { createSqliteStore } from '../../server/repositories/sqlite/index.js';

// perf/seed.js (specs/performance.md, розд. 4, критерій 2; ADR 015, «Засів») на рівні S.

// Засів і запис БД на диск: на навантаженій машині (паралельний прогін perf/) тест
// перевищував типові 5 с bun:test; 20 с — як SPAWN_TIMEOUT_MS у tests/e2e/startup.test.js.
setDefaultTimeout(20_000);

const dir = mkdtempSync(join(tmpdir(), 'spendwise-perf-seed-'));
const TODAY = '2026-12-05';
const seed = (name, options = {}) =>
  seedDb({ level: 'S', seed: 42, today: TODAY, dbPath: join(dir, name), ...options });

afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

test('те саме зерно й today → та сама сума; інше today чи зерно → інша', () => {
  const a = seed('a.db');
  expect(a.checksum).toMatch(/^[0-9a-f]{64}$/);
  expect(seed('b.db').checksum).toBe(a.checksum);
  expect(seed('c.db', { today: '2026-12-06' }).checksum).not.toBe(a.checksum);
  expect(seed('d.db', { seed: 43 }).checksum).not.toBe(a.checksum);
});

test('схема з міграцій, кількості за таблицею, perf-seed у кожній витраті, дати не в майбутньому', () => {
  seed('e.db');
  const db = new Database(join(dir, 'e.db'), { readonly: true });
  try {
    db.run('PRAGMA foreign_keys = ON');
    verifyDb(db);
    expect(appliedVersion(db)).toBeGreaterThanOrEqual(expectedVersion());
    const count = (sql) => db.query(sql).get().n;
    expect(count('SELECT count(*) AS n FROM expenses')).toBe(LEVELS.S.expenses);
    expect(count('SELECT count(*) AS n FROM categories')).toBe(LEVELS.S.categories);
    expect(count('SELECT count(*) AS n FROM categories WHERE limit_amount IS NOT NULL')).toBe(
      LEVELS.S.limited,
    );
    expect(count('SELECT count(*) AS n FROM idempotency_keys')).toBe(LEVELS.S.keys);
    expect(
      count("SELECT count(*) AS n FROM expenses WHERE description NOT LIKE 'perf-seed%'"),
    ).toBe(0);
    expect(count('SELECT max(length(description)) AS n FROM expenses')).toBeLessThanOrEqual(60);
    expect(count(`SELECT count(*) AS n FROM expenses WHERE spent_at > '${TODAY}'`)).toBe(0);
    expect(count('SELECT count(*) AS n FROM expenses WHERE amount < 10 OR amount > 5000')).toBe(0);
    expect(count('SELECT count(*) AS n FROM expenses WHERE created_at < spent_at')).toBe(0);
    // Логічна сума не залежить від schema_migrations.applied_at і читання файла з диска.
    expect(logicalChecksum(db)).toBe(seed('f.db').checksum);
  } finally {
    db.close();
  }
});

test('пули не перетинаються, усі id існують, розміри за spec 3.1', () => {
  const { pools, poolsPath } = seed('g.db');
  expect(JSON.parse(readFileSync(poolsPath, 'utf8'))).toEqual(pools);
  expect(pools.delete).toHaveLength(DELETE_POOL.S);
  expect(pools.put).toHaveLength(Math.min(PUT_POOL, LEVELS.S.expenses - DELETE_POOL.S));
  const all = [...pools.delete, ...pools.put];
  expect(new Set(all).size).toBe(all.length);

  const db = new Database(join(dir, 'g.db'), { readonly: true });
  try {
    const exists = (table, ids) =>
      db.query(`SELECT count(*) AS n FROM ${table} WHERE id IN (${ids.join(',')})`).get().n;
    expect(exists('expenses', all)).toBe(all.length);
    expect(exists('categories', pools.categories)).toBe(LEVELS.S.categories - 1);
    expect(pools.categories).not.toContain(pools.other);
    expect(db.query('SELECT is_default FROM categories WHERE id = ?').get(pools.other)).toEqual({
      is_default: 1,
    });
  } finally {
    db.close();
  }
});

test('CLI: друкує рівень, зерно, today і суму; наявний файл не перезаписує', () => {
  const path = join(dir, 'cli.db');
  const run = () =>
    Bun.spawnSync(
      ['bun', 'perf/seed.js', '--level', 'S', '--seed', '42', '--today', TODAY, '--db', path],
      { cwd: join(import.meta.dir, '../..') },
    );
  const first = run();
  expect(first.exitCode).toBe(0);
  expect(first.stdout.toString()).toContain(
    `level=S seed=42 today=${TODAY} checksum=${seed('h.db').checksum}`,
  );
  const second = run();
  expect(second.exitCode).toBe(1);
  expect(second.stderr.toString()).toContain('уже існує');
});

// Ключі ідемпотентності в межах TTL на момент прогону (spec 4.1, 4.3; ADR 010: TTL 24 год).
const NOW = new Date('2026-12-06T10:00:00Z');
const TTL_MS = 24 * 3_600_000;

/** Читає з файла й закриває з'єднання: на Windows відкритий файл не видалити. */
function read(path, fn) {
  const db = new Database(path, { readonly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
const keyTimes = (db) =>
  db
    .query('SELECT created_at FROM idempotency_keys ORDER BY initiator, key')
    .all()
    .map((r) => Date.parse(r.created_at));
const content = (db) => ({
  categories: db.query('SELECT * FROM categories ORDER BY id').all(),
  expenses: db.query('SELECT * FROM expenses ORDER BY id').all(),
});

test('засів S: ключі у вікні ≤ 23 год до 00:00 UTC дня today, формат ISO з Z', () => {
  seed('k.db');
  read(join(dir, 'k.db'), (db) => {
    const times = keyTimes(db);
    const todayMs = Date.parse(`${TODAY}T00:00:00Z`);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(KEY_WINDOW_MS);
    expect(Math.max(...times)).toBeLessThanOrEqual(todayMs);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(todayMs - KEY_WINDOW_MS);
    const sample = db.query('SELECT created_at FROM idempotency_keys LIMIT 1').get().created_at;
    expect(new Date(sample).toISOString()).toBe(sample);
  });
});

test('зсув: найновіший — now − 1 хв, жоден не старший за TTL, різниці ті самі, витрати й категорії ті самі', () => {
  const { checksum } = seed('l.db');
  const ref = join(dir, 'l.db');
  const copy = join(dir, 'l-copy.db');
  copyFileSync(ref, copy);
  const [before, data] = read(copy, (db) => [keyTimes(db), content(db)]);

  const out = shiftKeys({ dbPath: copy, now: NOW });

  const after = read(copy, keyTimes);
  expect(out.count).toBe(LEVELS.S.keys);
  expect(out.newest).toBe(new Date(NOW.getTime() - 60_000).toISOString());
  expect(Math.max(...after)).toBe(NOW.getTime() - 60_000);
  expect(NOW.getTime() - Math.min(...after)).toBeLessThan(TTL_MS);
  const delta = after[0] - before[0];
  expect(after.map((t, i) => t - before[i])).toEqual(before.map(() => delta));
  expect(read(copy, content)).toEqual(data);
  // Еталон не зсувається: його логічна сума та сама.
  expect(read(ref, logicalChecksum)).toBe(checksum);
});

test('головне: POST /expenses з новим ключем на зсунутій копії не видаляє засіяних ключів', async () => {
  const { pools } = seed('m.db');
  const copy = join(dir, 'm-copy.db');
  copyFileSync(join(dir, 'm.db'), copy);
  shiftKeys({ dbPath: copy, now: NOW });

  const db = openDb(copy);
  const app = createApp({ store: createSqliteStore({ db, now: () => NOW }), now: () => NOW });
  try {
    const seeded = () =>
      db.query("SELECT count(*) AS n FROM idempotency_keys WHERE key LIKE 'perf-seed-%'").get().n;
    expect(seeded()).toBe(LEVELS.S.keys);
    const res = await app.inject({
      method: 'POST',
      url: '/expenses',
      payload: { category_id: pools.categories[0], amount: 10, spent_at: '2026-12-06' },
      headers: { 'content-type': 'application/json', 'idempotency-key': 'perf-new-1' },
    });
    expect(res.statusCode).toBe(201);
    expect(seeded()).toBe(LEVELS.S.keys);
    expect(db.query('SELECT count(*) AS n FROM idempotency_keys').get().n).toBe(LEVELS.S.keys + 1);
  } finally {
    await app.close();
    db.close();
  }
});

test('зсув файла з вікном ключів > 23 год → помилка, файл не змінено; CLI — код 1', () => {
  seed('n.db');
  const path = join(dir, 'n.db');
  const db = new Database(path);
  db.query("UPDATE idempotency_keys SET created_at = '2026-11-01T00:00:00.000Z' WHERE key = ?").run(
    'perf-seed-1',
  );
  db.close();
  const before = read(path, keyTimes);
  expect(() => shiftKeys({ dbPath: path, now: NOW })).toThrow('засійте заново');
  expect(read(path, keyTimes)).toEqual(before);

  const cli = Bun.spawnSync(
    ['bun', 'perf/seed.js', '--shift-keys', '--db', path, '--now', NOW.toISOString()],
    { cwd: join(import.meta.dir, '../..') },
  );
  expect(cli.exitCode).toBe(1);
  expect(cli.stderr.toString()).toContain('> 23 год');
});
