// Аналіз запитів БД (specs/performance.md, розд. 6.1; ADR 015, «Аналіз БД»):
//   bun perf/db-analysis.js --db <файл> [--today YYYY-MM-DD] [--month YYYY-MM] [--runs 100]
//   … --volume <том>   локально: в одноразовому контейнері з IMAGE (прагми — як в образі),
//                      --db — шлях у томі відносно /data, наприклад perf/perf-M-42.db
// Для E1 (перша сторінка й сторінка за курсором із середини списку, limit 50; ADR 016), R1 (обидва
// запити), R2 і запитів E2 (з I): EXPLAIN QUERY PLAN, COUNT(*) з тією самою
// умовою, `runs` виконань all() підготовленого запиту (медіана, p95), рядки й байти JSON.stringify,
// PRAGMA journal_mode і synchronous. SQL — той самий об'єкт SQL, що в server/repositories/sqlite/.
// Аналіз — на копії еталона поруч (<БД>.analysis) після зсуву ключів (spec 4.3), як перед прогоном;
// еталон лише читається, копія видаляється. Запити E2 — у BEGIN IMMEDIATE … ROLLBACK, кожен повтор —
// у власному SAVEPOINT … ROLLBACK TO … RELEASE: усі повтори починають з того самого стану.
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { last30Days, monthRange } from '../server/core/reports.js';
import { kyivToday, sqliteTimestamp } from '../server/core/time.js';
import { SQL as CATEGORIES } from '../server/repositories/sqlite/categories.js';
import { SQL as EXPENSES } from '../server/repositories/sqlite/expenses.js';
import { SQL as KEYS } from '../server/repositories/sqlite/idempotency-keys.js';
import { shiftKeys } from './seed.js';
import { percentile } from './stats.js';

/** TTL ключів ідемпотентності (ADR 010), як cutoff у server/services/idempotency.js. */
const TTL_MS = 24 * 60 * 60 * 1000;
/** Ліміт сторінки E1 за замовчуванням (контракт API, «Вхідні поля»). */
const E1_LIMIT = 50;

/** Попередній місяць відносно `today`: повний місяць даних. */
export function previousMonth(today) {
  const [y, m] = today.split('-').map(Number);
  const total = y * 12 + (m - 1) - 1;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/**
 * Запити й COUNT(*) з тією самою умовою. `params(i)` — параметри i-го виконання.
 * @returns {{ id: string, sql: string, count: string | null, params: (i: number) => object, write?: boolean }[]}
 */
export function queries(db, { today, month, now }) {
  const w = last30Days(today);
  const m = monthRange(month);
  const category = db
    .query('SELECT id FROM categories WHERE limit_amount IS NOT NULL ORDER BY id LIMIT 1')
    .get()?.id;
  const cutoff = new Date(now.getTime() - TTL_MS).toISOString();
  // Курсор — витрата посередині списку; OFFSET лише тут, щоб її знайти, а не в застосунку.
  const middle = db
    .query(
      'SELECT spent_at, id FROM expenses ORDER BY spent_at DESC, id DESC LIMIT 1 OFFSET (SELECT COUNT(*) / 2 FROM expenses)',
    )
    .get();
  return [
    {
      id: 'E1 first page',
      sql: EXPENSES.listFirstPage,
      count: 'SELECT COUNT(*) AS n FROM expenses',
      params: () => ({ limit: E1_LIMIT }),
    },
    {
      id: 'E1 cursor page',
      sql: EXPENSES.listPageAfter,
      count: 'SELECT COUNT(*) AS n FROM expenses WHERE (spent_at, id) < ($before_date, $before_id)',
      params: () => ({
        before_date: middle?.spent_at ?? today,
        before_id: middle?.id ?? 0,
        limit: E1_LIMIT,
      }),
    },
    {
      id: 'R1 totalsByCategory',
      sql: EXPENSES.totalsByCategory,
      count: 'SELECT COUNT(*) AS n FROM expenses e WHERE e.spent_at BETWEEN $from AND $to',
      params: () => w,
    },
    {
      id: 'R1 limitsWithSpent',
      sql: CATEGORIES.limitsWithSpent,
      count: `SELECT COUNT(*) AS n FROM categories c
LEFT JOIN expenses e ON e.category_id = c.id AND e.spent_at BETWEEN $from AND $to
WHERE c.limit_amount IS NOT NULL`,
      params: () => w,
    },
    {
      id: 'R2 totalsByCategory',
      sql: EXPENSES.totalsByCategory,
      count: 'SELECT COUNT(*) AS n FROM expenses e WHERE e.spent_at BETWEEN $from AND $to',
      params: () => m,
    },
    {
      id: 'E2 I deleteOlderThan',
      sql: KEYS.deleteOlderThan,
      count: 'SELECT COUNT(*) AS n FROM idempotency_keys WHERE created_at < $cutoff',
      params: () => ({ cutoff }),
      write: true,
    },
    {
      id: 'E2 I find',
      sql: KEYS.find,
      count:
        'SELECT COUNT(*) AS n FROM idempotency_keys WHERE initiator = $initiator AND key = $key',
      params: (i) => ({ initiator: 'local', key: `db-analysis-${i}` }),
      write: true,
    },
    {
      id: 'E2 categories.getById',
      sql: CATEGORIES.getById,
      count: 'SELECT COUNT(*) AS n FROM categories WHERE id = $id',
      params: () => ({ id: category }),
      write: true,
    },
    {
      id: 'E2 expenses.insert',
      sql: EXPENSES.insert,
      count: null,
      params: () => ({
        category_id: category,
        amount: 100,
        description: 'db-analysis',
        spent_at: today,
        created_at: sqliteTimestamp(new Date(`${today}T12:00:00Z`)),
      }),
      write: true,
    },
    {
      id: 'E2 expenses.sumForCategory',
      sql: EXPENSES.sumForCategory,
      count:
        'SELECT COUNT(*) AS n FROM expenses WHERE category_id = $category_id AND spent_at BETWEEN $from AND $to',
      params: () => ({ category_id: category, ...w }),
      write: true,
    },
    {
      id: 'E2 I insert',
      sql: KEYS.insert,
      count: null,
      params: (i) => ({
        initiator: 'local',
        key: `db-analysis-${i}`,
        request_hash: '0'.repeat(64),
        result: '{}',
        created_at: `${today}T12:00:00.000Z`,
      }),
      write: true,
    },
  ];
}

/** Без параметрів, яких SQL не згадує: strict-режим bun:sqlite відкидає зайві ключі. */
const only = (sql, params) =>
  Object.fromEntries(Object.entries(params).filter(([k]) => sql.includes(`$${k}`)));

function analyse(db, q, runs) {
  const first = q.params(0);
  // prepare + finalize: кешований db.query() з EXPLAIN запиту запису лишається «in progress»,
  // і SAVEPOINT далі відмовляє.
  const explain = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`);
  const plan = explain.all(only(q.sql, first)).map((r) => r.detail);
  explain.finalize();
  const counted = q.count ? db.query(q.count).get(only(q.count, first)).n : null;
  const stmt = db.prepare(q.sql);
  const modifies = /^\s*(INSERT|UPDATE|DELETE)\b/i.test(q.sql);
  const times = [];
  const changes = [];
  let result = [];
  for (let i = 0; i < runs; i++) {
    const params = only(q.sql, q.params(i));
    if (q.write) db.run('SAVEPOINT analysis');
    const t = performance.now();
    if (modifies) changes.push(stmt.run(params).changes);
    else result = stmt.all(params);
    times.push(performance.now() - t);
    if (q.write) {
      db.run('ROLLBACK TO analysis');
      db.run('RELEASE analysis');
    }
  }
  stmt.finalize();
  const sorted = Float64Array.from(times).sort();
  return {
    id: q.id,
    sql: q.sql,
    params: first,
    plan,
    // Назва індексу або PRIMARY KEY / INTEGER PRIMARY KEY.
    indexes: [
      ...new Set(
        plan.flatMap((d) =>
          [...d.matchAll(/USING (?:COVERING )?(?:INDEX (\w+)|((?:INTEGER )?PRIMARY KEY))/g)].map(
            (x) => x[1] ?? x[2],
          ),
        ),
      ),
    ],
    temp_btree: plan.filter((d) => d.includes('TEMP B-TREE')),
    scan: plan.filter((d) => /^SCAN /.test(d)),
    count: counted,
    runs,
    first_ms: times[0],
    median_ms: percentile(sorted, 50),
    p95_ms: percentile(sorted, 95),
    // Рядки, які зачепив запис, у кожному повторі; для читання — null.
    changes: modifies ? changes : null,
    rows: result.length,
    bytes: Buffer.byteLength(JSON.stringify(result)),
  };
}

/**
 * `dbPath` — еталон: лише копіюється. `shift: false` — без зсуву ключів (перевірка SAVEPOINT).
 * @param {{ dbPath: string, now?: Date, today?: string, month?: string, runs?: number, shift?: boolean }} options
 */
export function dbAnalysis({
  dbPath,
  now = new Date(),
  today = kyivToday(now),
  month = previousMonth(today),
  runs = 100,
  shift = true,
}) {
  const copy = `${dbPath}.analysis`;
  const clean = () => {
    rmSync(copy, { force: true });
    rmSync(`${copy}-journal`, { force: true });
  };
  clean();
  copyFileSync(dbPath, copy);
  try {
    const shifted = shift ? shiftKeys({ dbPath: copy, now }) : null;
    const db = new Database(copy, { strict: true });
    try {
      // Прагми — до будь-яких змін, як їх бачить застосунок: він їх не задає (specs/db.md).
      const { journal_mode } = db.query('PRAGMA journal_mode').get();
      const { synchronous } = db.query('PRAGMA synchronous').get();
      db.run('PRAGMA foreign_keys = ON');
      const all = queries(db, { today, month, now });
      const results = all.filter((q) => !q.write).map((q) => analyse(db, q, runs));
      db.run('BEGIN IMMEDIATE');
      try {
        for (const q of all.filter((x) => x.write)) results.push(analyse(db, q, runs));
      } finally {
        db.run('ROLLBACK');
      }
      return {
        db: dbPath,
        copy,
        shifted,
        sqlite: db.query('SELECT sqlite_version() AS v').get().v,
        bun: Bun.version,
        now: now.toISOString(),
        today,
        month,
        journal_mode,
        synchronous,
        queries: results,
      };
    } finally {
      db.close(true); // одразу, а не коли звільняться кешовані запити: копію далі видаляємо
    }
  } finally {
    clean();
  }
}

const ms = (v) => v.toFixed(3);

export function table(report) {
  const rows = [
    [
      'запит',
      'COUNT(*)',
      'рядків',
      'байт',
      'changes',
      'перше мс',
      'медіана мс',
      'p95 мс',
      'індекси',
      'TEMP B-TREE',
    ],
  ];
  for (const q of report.queries) {
    rows.push([
      q.id,
      String(q.count ?? '—'),
      String(q.rows),
      String(q.bytes),
      q.changes ? String(q.changes[0]) : '—',
      ms(q.first_ms),
      ms(q.median_ms),
      ms(q.p95_ms),
      q.indexes.join(',') || q.scan.join('; ') || '—',
      q.temp_btree.length ? 'так' : 'ні',
    ]);
  }
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(width[i])).join('  ')).join('\n');
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      db: { type: 'string' },
      today: { type: 'string' },
      month: { type: 'string' },
      runs: { type: 'string', default: '100' },
      volume: { type: 'string' },
    },
  });
  if (!values.db) {
    console.error(
      'Використання: bun perf/db-analysis.js --db <файл> [--today YYYY-MM-DD] [--month YYYY-MM] [--runs 100]',
    );
    process.exit(2);
  }
  if (values.volume) {
    const { describeImage, inImage } = await import('./docker.js');
    console.log(`образ: ${describeImage()}`);
    const pass = ['today', 'month', 'runs'].flatMap((k) =>
      values[k] ? [`--${k}`, values[k]] : [],
    );
    const db = `/data/${values.db.replace(/^\/+/, '')}`;
    try {
      inImage(values.volume, ['bun', 'perf/db-analysis.js', '--db', db, ...pass]);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
    process.exit(0);
  }
  const report = dbAnalysis({
    dbPath: values.db,
    today: values.today,
    month: values.month,
    runs: Number(values.runs),
  });
  const out = join('perf', 'results', 'db-analysis', `${basename(values.db)}.json`);
  mkdirSync(join('perf', 'results', 'db-analysis'), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(
    `${report.db}: SQLite ${report.sqlite}, Bun ${report.bun}, journal_mode=${report.journal_mode}, synchronous=${report.synchronous}, now=${report.now}, today=${report.today}, month=${report.month}`,
  );
  const k = report.shifted;
  console.log(
    `копія ${report.copy}: shift-keys keys=${k?.count} oldest=${k?.oldest} newest=${k?.newest}; changes — у першому повторі запису`,
  );
  console.log(table(report));
  for (const q of report.queries) console.log(`\n${q.id}:\n  ${q.plan.join('\n  ')}`);
  console.log(`\n→ ${out}`);
}
