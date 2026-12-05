import { Database } from 'bun:sqlite';
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dbAnalysis, previousMonth } from '../../perf/db-analysis.js';
import { logicalChecksum, seedDb } from '../../perf/seed.js';
import { SQL as CATEGORIES } from '../../server/repositories/sqlite/categories.js';
import { SQL as EXPENSES } from '../../server/repositories/sqlite/expenses.js';

// perf/db-analysis.js (specs/performance.md, розд. 6.1, критерій 8) на засіяній БД рівня S.

const dir = mkdtempSync(join(tmpdir(), 'spendwise-perf-db-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

test('попередній місяць, зокрема через межу року', () => {
  expect(previousMonth('2026-12-05')).toBe('2026-11');
  expect(previousMonth('2027-01-31')).toBe('2026-12');
});

test('E1, R1, R2, E2: SQL репозиторіїв, плани з індексами, прагми; БД після аналізу та сама', () => {
  const dbPath = join(dir, 's.db');
  const { checksum } = seedDb({ level: 'S', seed: 7, today: '2026-12-05', dbPath });
  const report = dbAnalysis({ dbPath, today: '2026-12-05', runs: 5 });

  expect(report.journal_mode).toBe('delete');
  expect(typeof report.synchronous).toBe('number');
  const byId = Object.fromEntries(report.queries.map((q) => [q.id, q]));
  expect(Object.keys(byId)).toEqual([
    'E1',
    'R1 totalsByCategory',
    'R1 limitsWithSpent',
    'R2 totalsByCategory',
    'E2 I deleteOlderThan',
    'E2 I find',
    'E2 categories.getById',
    'E2 expenses.insert',
    'E2 expenses.sumForCategory',
    'E2 I insert',
  ]);
  // Той самий текст SQL, що виконує застосунок.
  expect(byId.E1.sql).toBe(EXPENSES.list);
  expect(byId['R1 totalsByCategory'].sql).toBe(EXPENSES.totalsByCategory);
  expect(byId['R1 limitsWithSpent'].sql).toBe(CATEGORIES.limitsWithSpent);
  expect(byId['E2 expenses.sumForCategory'].sql).toBe(EXPENSES.sumForCategory);

  // Плани за specs/db.md.
  expect(byId.E1.indexes).toEqual(['expenses_spent_at']);
  expect(byId.E1.temp_btree).toEqual([]);
  expect(byId['R2 totalsByCategory'].indexes).toContain('expenses_spent_at');
  expect(byId['R1 limitsWithSpent'].indexes).toEqual(['expenses_category_spent_at']);
  expect(byId['E2 expenses.sumForCategory'].indexes).toEqual(['expenses_category_spent_at']);

  expect(byId.E1).toMatchObject({ count: 1000, rows: 1000, runs: 5 });
  expect(byId.E1.bytes).toBeGreaterThan(1000);
  expect(byId['R1 totalsByCategory'].count).toBeGreaterThan(0);
  for (const q of report.queries) expect(q.p95_ms).toBeGreaterThanOrEqual(q.median_ms);

  // Записи E2 відкочено.
  const db = new Database(dbPath, { readonly: true });
  try {
    expect(logicalChecksum(db)).toBe(checksum);
  } finally {
    db.close();
  }
});
