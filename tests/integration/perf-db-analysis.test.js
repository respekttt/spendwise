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

const TODAY = '2026-12-05';
const dbPath = join(dir, 's.db');
const { checksum } = seedDb({ level: 'S', seed: 7, today: TODAY, dbPath });
const deleteOlderThan = (report) => report.queries.find((q) => q.id === 'E2 I deleteOlderThan');

function expectReferenceUnchanged() {
  const db = new Database(dbPath, { readonly: true });
  try {
    expect(logicalChecksum(db)).toBe(checksum);
  } finally {
    db.close();
  }
  expect(existsSync(`${dbPath}.analysis`)).toBe(false); // копію прибрано
}

test('E1, R1, R2, E2: SQL репозиторіїв, плани з індексами, прагми; еталон після аналізу той самий', () => {
  const report = dbAnalysis({ dbPath, today: TODAY, runs: 5 });

  expect(report.journal_mode).toBe('delete');
  expect(typeof report.synchronous).toBe('number');
  const byId = Object.fromEntries(report.queries.map((q) => [q.id, q]));
  expect(Object.keys(byId)).toEqual([
    'E1 first page',
    'E1 cursor page',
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
  expect(byId['E1 first page'].sql).toBe(EXPENSES.listFirstPage);
  expect(byId['E1 cursor page'].sql).toBe(EXPENSES.listPageAfter);
  expect(byId['R1 totalsByCategory'].sql).toBe(EXPENSES.totalsByCategory);
  expect(byId['R1 limitsWithSpent'].sql).toBe(CATEGORIES.limitsWithSpent);
  expect(byId['E2 expenses.sumForCategory'].sql).toBe(EXPENSES.sumForCategory);

  // Плани за specs/db.md.
  for (const e1 of [byId['E1 first page'], byId['E1 cursor page']]) {
    expect(e1.indexes).toEqual(['expenses_spent_at']);
    expect(e1.temp_btree).toEqual([]);
  }
  expect(byId['E1 first page'].scan).toEqual(['SCAN expenses USING INDEX expenses_spent_at']);
  expect(byId['E1 cursor page'].plan[0]).toStartWith(
    'SEARCH expenses USING INDEX expenses_spent_at',
  );
  expect(byId['R2 totalsByCategory'].indexes).toContain('expenses_spent_at');
  expect(byId['R1 limitsWithSpent'].indexes).toEqual(['expenses_category_spent_at']);
  expect(byId['E2 expenses.sumForCategory'].indexes).toEqual(['expenses_category_spent_at']);

  // Сторінка — 50 рядків з 1000; курсор посередині: після нього лишається половина списку.
  expect(byId['E1 first page']).toMatchObject({ count: 1000, rows: 50, runs: 5 });
  expect(byId['E1 cursor page']).toMatchObject({ count: 499, rows: 50, runs: 5 });
  expect(byId['E1 cursor page'].params).toMatchObject({ limit: 50 });
  expect(byId['E1 first page'].bytes).toBeGreaterThan(1000);
  expect(byId['R1 totalsByCategory'].count).toBeGreaterThan(0);
  for (const q of report.queries) expect(q.p95_ms).toBeGreaterThanOrEqual(q.median_ms);

  for (const q of report.queries) expect(q.first_ms).toBeGreaterThan(0);
  expect(byId['E1 first page'].changes).toBeNull();
  expect(byId['E2 expenses.insert'].changes).toEqual([1, 1, 1, 1, 1]);
  expectReferenceUnchanged();
});

test('зсунута копія: deleteOlderThan не зачіпає жодного ключа', () => {
  const report = dbAnalysis({ dbPath, today: TODAY, runs: 5 });
  expect(report.shifted.count).toBeGreaterThan(0);
  expect(deleteOlderThan(report).count).toBe(0);
  expect(deleteOlderThan(report).changes).toEqual([0, 0, 0, 0, 0]);
  expectReferenceUnchanged();
});

test('копія без зсуву, ключі прострочені: SAVEPOINT повертає стан — changes однакові й > 0', () => {
  // Ключі засіву — у 23 год до 00:00 UTC TODAY; cutoff = now − 24 год посередині вікна.
  const now = new Date(`${TODAY}T12:00:00Z`);
  const report = dbAnalysis({ dbPath, now, today: TODAY, runs: 20, shift: false });
  const q = deleteOlderThan(report);
  expect(report.shifted).toBeNull();
  expect(q.count).toBeGreaterThan(0);
  expect(q.changes).toEqual(Array(20).fill(q.count));
  expect(q.median_ms).toBeGreaterThan(0);
  expectReferenceUnchanged();
});
