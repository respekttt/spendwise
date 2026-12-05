import { Database } from 'bun:sqlite';
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DELETE_POOL, LEVELS, logicalChecksum, PUT_POOL, seedDb } from '../../perf/seed.js';
import { verifyDb } from '../../server/db/index.js';
import { appliedVersion, expectedVersion } from '../../server/db/migrate.js';

// perf/seed.js (specs/performance.md, розд. 4, критерій 2; ADR 015, «Засів») на рівні S.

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
