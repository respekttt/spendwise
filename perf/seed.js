// Детермінований засів еталонної БД (specs/performance.md, розд. 4; ADR 015, «Засів»):
//   bun perf/seed.js --level S|M|L|XL --seed <ціле> --db <шлях> [--today YYYY-MM-DD]
//   bun perf/seed.js --shift-keys --db <шлях> [--now <ISO>]   зсув ключів на копії перед прогоном (spec 4.3)
//   bun perf/seed.js --level … --seed … --volume <том>   локально: в одноразовому контейнері з IMAGE
//     у /data/perf/perf-<рівень>-<зерно>.db тому; пули — копією в perf/results/pools/
// Схема — міграціями застосунку (migrate, усі види); дані — через bun:sqlite пачками в транзакціях;
// потім ANALYZE. Поруч з БД — <шлях>.pools.json (пули id для perf/load.js).
// Друкує логічну контрольну суму разом з рівнем, зерном і today: дати рахуються від today,
// тож сума однакова лише для однакової трійки (рівень, зерно, today).
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { normalizeCategoryName } from '../server/core/categories.js';
import { requestHash } from '../server/core/idempotency.js';
import { addDays, kyivToday, sqliteTimestamp } from '../server/core/time.js';
import { KINDS, migrate } from '../server/db/migrate.js';

const HOUR_MS = 3_600_000;
const BATCH = 10_000;
/** Ширина вікна `created_at` ключів ідемпотентності (spec 4.1, 4.3): після зсуву найстаріший молодший за TTL. */
export const KEY_WINDOW_MS = 23 * HOUR_MS;

/** spec 4.1. `categories` — разом з «Інше»; `days` — глибина `spent_at` (spec 4.2: S, M — 3 роки; L, XL — пропорційно, ~10 витрат на день). */
export const LEVELS = {
  S: { expenses: 1_000, categories: 10, limited: 5, keys: 1_000, days: 1_095 },
  M: { expenses: 10_000, categories: 15, limited: 8, keys: 10_000, days: 1_095 },
  L: { expenses: 100_000, categories: 20, limited: 10, keys: 100_000, days: 10_000 },
  XL: { expenses: 1_000_000, categories: 20, limited: 10, keys: 100_000, days: 100_000 },
};

/**
 * Розмір пулу DELETE (spec 3.1: ≥ 1,1 × кількість DELETE у прогоні): S — Н3 (100);
 * M, L — Н4 `DELETE /expenses/:id` 20/с × 120 с = 2 400 → 2 640, що покриває й Н2 (1 100) і Н5 (300).
 */
export const DELETE_POOL = { S: 100, M: 2_640, L: 2_640, XL: 2_640 };
export const PUT_POOL = 1_000;

const NAMES = [
  'Продукти',
  'Транспорт',
  'Кафе',
  'Комунальні',
  'Зв’язок',
  'Здоров’я',
  'Одяг',
  'Розваги',
  'Дім',
  'Подарунки',
  'Освіта',
  'Спорт',
  'Книги',
  'Подорожі',
  'Тварини',
  'Краса',
  'Техніка',
  'Благодійність',
  'Авто',
];
const WORDS =
  'хліб молоко кава таксі метро обід вечеря квитки ліки аптека сир овочі фрукти книга подарунок кіно оренда світло вода інтернет'.split(
    ' ',
  );

/** mulberry32: детермінований PRNG зі зерна, [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rand, n) => Math.floor(rand() * n);

/** Логнормальна сума 10–5 000 з двома знаками (медіана ~150; поза межами — нове значення). */
function amount(rand) {
  for (;;) {
    const z = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    const value = Math.round(Math.exp(Math.log(150) + z) * 100) / 100;
    if (value >= 10 && value <= 5000) return value;
  }
}

/** `perf-seed` і цілі слова кирилицею, разом 9–60 символів. */
function description(rand) {
  const max = 9 + int(rand, 52);
  let text = 'perf-seed';
  for (;;) {
    const word = ` ${WORDS[int(rand, WORDS.length)]}`;
    if (text.length + word.length > max) return text;
    text += word;
  }
}

/** Кумулятивні ваги категорій: Zipf 1/(i+1) — кілька частих, решта рідкісні; «Інше» — 10 %. */
function categoryPicker(ids, otherId) {
  const weights = ids.map((_, i) => 0.9 / (i + 1));
  const sum = weights.reduce((a, b) => a + b, 0);
  const cumulative = [];
  let acc = 0;
  for (const w of weights) {
    acc += (w / sum) * 0.9;
    cumulative.push(acc);
  }
  return (rand) => {
    const u = rand();
    const i = cumulative.findIndex((c) => u < c);
    return i === -1 ? otherId : ids[i];
  };
}

/** Перші `k` елементів випадкової перестановки 1..n (частковий Fisher–Yates). */
function sample(rand, n, k) {
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) a[i] = i + 1;
  for (let i = 0; i < k; i++) {
    const j = i + int(rand, n - i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return Array.from(a.subarray(0, k));
}

const TABLES = [
  ['categories', 'id, name, name_normalized, limit_amount, is_default', 'id'],
  ['expenses', 'id, category_id, amount, description, spent_at, created_at', 'id'],
  // WITHOUT ROWID без id: порядок за первинним ключем.
  ['idempotency_keys', 'initiator, key, request_hash, result, created_at', 'initiator, key'],
];

/** SHA-256 вмісту трьох таблиць у фіксованому порядку рядків і колонок; schema_migrations не входить. */
export function logicalChecksum(db) {
  const hash = createHash('sha256');
  for (const [table, columns, order] of TABLES) {
    hash.update(`${table}\n`);
    // iterate(), не all(): XL — мільйон рядків, без масиву в пам'яті.
    for (const row of db.query(`SELECT ${columns} FROM ${table} ORDER BY ${order}`).iterate()) {
      hash.update(`${JSON.stringify(Object.values(row))}\n`);
    }
  }
  return hash.digest('hex');
}

/**
 * @param {{ level: string, seed: number, today: string, dbPath: string }} options
 * @returns {{ checksum: string, pools: object, poolsPath: string }}
 */
export function seedDb({ level, seed, today, dbPath }) {
  const cfg = LEVELS[level];
  if (!cfg) throw new Error(`рівень: очікується ${Object.keys(LEVELS).join('|')}`);
  if (!Number.isInteger(seed)) throw new Error('зерно: очікується ціле число');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || addDays(today, 0) !== today) {
    throw new Error('today: очікується реальна дата YYYY-MM-DD');
  }
  if (existsSync(dbPath)) throw new Error(`${dbPath} уже існує: засів пише лише в новий файл`);

  mkdirSync(dirname(dbPath), { recursive: true });
  const rand = mulberry32(seed);
  // Окремий потік того самого PRNG для часу ключів: решта засіву (суми, дати, пули) не зсувається.
  const keyRand = mulberry32(seed ^ 0x9e3779b9);
  const db = new Database(dbPath, { create: true, strict: true });
  try {
    db.run('PRAGMA foreign_keys = ON');
    migrate(db, KINDS);
    // Лише на це з'єднання, у файл не записується; journal_mode не чіпаємо — він зберігається у файлі.
    db.run('PRAGMA synchronous = OFF');

    const otherId = db.query('SELECT id FROM categories WHERE is_default = 1').get().id;
    const insertCategory = db.query(
      'INSERT INTO categories (name, name_normalized, limit_amount) VALUES ($name, $nn, $limit) RETURNING id',
    );
    const categoryIds = [];
    const limits = new Map([[otherId, null]]);
    db.transaction(() => {
      NAMES.slice(0, cfg.categories - 1).forEach((name, i) => {
        const limit = i < cfg.limited ? (20 + int(rand, 181)) * 100 : null;
        const { id } = insertCategory.get({ name, nn: normalizeCategoryName(name), limit });
        categoryIds.push(id);
        limits.set(id, limit);
      });
    })();
    const pickCategory = categoryPicker(categoryIds, otherId);

    const insertExpense = db.query(
      `INSERT INTO expenses (category_id, amount, description, spent_at, created_at)
       VALUES ($category_id, $amount, $description, $spent_at, $created_at) RETURNING id`,
    );
    const insertKey = db.query(
      `INSERT INTO idempotency_keys (initiator, key, request_hash, result, created_at)
       VALUES ('local', $key, $hash, $result, $created_at)`,
    );
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    // created_at (UTC) не раніше дня spent_at і не пізніше 00:00 UTC дня today (02:00–03:00 за Києвом).
    const createdCap = todayMs;

    for (let start = 0; start < cfg.expenses; start += BATCH) {
      db.transaction(() => {
        for (let i = start; i < Math.min(start + BATCH, cfg.expenses); i++) {
          // Свіжіші дні щільніші: вік = days × u², частка за 30 днів ≈ √(30 / days).
          const u = rand();
          const spent_at = addDays(today, -Math.floor(cfg.days * u * u));
          const createdMs = Math.min(
            Date.parse(`${spent_at}T00:00:00Z`) + (3 + rand() * 45) * HOUR_MS,
            createdCap,
          );
          const body = {
            amount: amount(rand),
            category_id: pickCategory(rand),
            description: description(rand),
            spent_at,
          };
          const created_at = sqliteTimestamp(new Date(createdMs));
          const { id } = insertExpense.get({ ...body, created_at });
          if (i < cfg.keys) {
            const { category_id, amount: sum, description: text } = body;
            // Порядок полів — як у відповіді POST /expenses.
            const expense = {
              id,
              category_id,
              amount: sum,
              description: text,
              spent_at,
              created_at,
            };
            insertKey.run({
              key: `perf-seed-${id}`,
              hash: requestHash('POST', '/expenses', body),
              result: JSON.stringify({
                expense,
                limit_amount: limits.get(body.category_id),
                spent: 0,
              }),
              // Вікно (today − 23 год, today]; перед прогоном зсувається до now (shiftKeys).
              created_at: new Date(todayMs - keyRand() * KEY_WINDOW_MS).toISOString(),
            });
          }
        }
      })();
    }
    db.run('ANALYZE');

    const picked = sample(rand, cfg.expenses, DELETE_POOL[level] + PUT_POOL);
    const pools = {
      level,
      seed,
      today,
      delete: picked.slice(0, DELETE_POOL[level]),
      put: picked.slice(DELETE_POOL[level]),
      categories: categoryIds,
      other: otherId,
    };
    const poolsPath = `${dbPath}.pools.json`;
    writeFileSync(poolsPath, JSON.stringify(pools));
    return { checksum: logicalChecksum(db), pools, poolsPath };
  } finally {
    db.close();
  }
}

/**
 * Зсув ключів ідемпотентності (spec 4.3): усі `created_at` на одну дельту, найновіший — `now − 1 хв`.
 * Лише копія еталона; інших таблиць не чіпає. Вікно ширше за 23 год — помилка (старий засів).
 * @param {{ dbPath: string, now: Date }} options
 * @returns {{ count: number, oldest: string, newest: string }}
 */
export function shiftKeys({ dbPath, now }) {
  if (Number.isNaN(now.getTime())) throw new Error('now: очікується час ISO');
  if (!existsSync(dbPath)) throw new Error(`${dbPath} не існує`);
  const db = new Database(dbPath, { strict: true });
  try {
    return db.transaction(() => {
      const rows = db.query('SELECT initiator, key, created_at FROM idempotency_keys').all();
      if (rows.length === 0) return { count: 0, oldest: null, newest: null };
      const times = rows.map((r) => Date.parse(r.created_at));
      // Не Math.min(...times): L — 100 000 аргументів.
      const min = times.reduce((a, b) => Math.min(a, b));
      const max = times.reduce((a, b) => Math.max(a, b));
      if (max - min > KEY_WINDOW_MS) {
        throw new Error(
          `вікно ключів ${((max - min) / HOUR_MS).toFixed(1)} год > 23 год: еталон засіяно старою версією perf/seed.js, засійте заново`,
        );
      }
      const delta = now.getTime() - 60_000 - max;
      const update = db.query(
        'UPDATE idempotency_keys SET created_at = $at WHERE initiator = $initiator AND key = $key',
      );
      rows.forEach((r, i) => {
        update.run({
          at: new Date(times[i] + delta).toISOString(),
          initiator: r.initiator,
          key: r.key,
        });
      });
      return {
        count: rows.length,
        oldest: new Date(min + delta).toISOString(),
        newest: new Date(max + delta).toISOString(),
      };
    })();
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      level: { type: 'string' },
      seed: { type: 'string' },
      today: { type: 'string' },
      db: { type: 'string' },
      volume: { type: 'string' },
      'shift-keys': { type: 'boolean', default: false },
      now: { type: 'string' },
    },
  });
  if (values['shift-keys']) {
    if (!values.db) {
      console.error('Використання: bun perf/seed.js --shift-keys --db <шлях> [--now <ISO>]');
      process.exit(2);
    }
    try {
      const now = values.now ? new Date(values.now) : new Date();
      const { count, oldest, newest } = shiftKeys({ dbPath: values.db, now });
      console.log(`shift-keys db=${values.db} keys=${count} oldest=${oldest} newest=${newest}`);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
    process.exit(0);
  }
  if (!values.level || values.seed === undefined || !values.db === !values.volume) {
    console.error(
      'Використання: bun perf/seed.js --level S|M|L|XL --seed <ціле> (--db <шлях> | --volume <том>) [--today YYYY-MM-DD]',
    );
    process.exit(2);
  }
  // Один раз на старті: дати засіву не мають залежати від того, скільки триває засів.
  const today = values.today ?? kyivToday(new Date());
  if (values.volume) {
    const { describeImage, inImage, resultsDir } = await import('./docker.js');
    const file = `perf-${values.level}-${values.seed}.db`;
    console.log(`образ: ${describeImage()}`);
    const args = ['--level', values.level, '--seed', values.seed, '--today', today];
    try {
      inImage(values.volume, ['bun', 'perf/seed.js', ...args, '--db', `/data/perf/${file}`]);
      const pools = inImage(values.volume, ['cat', `/data/perf/${file}.pools.json`], {
        capture: true,
      });
      const copy = join(resultsDir, 'pools', `${file}.pools.json`);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, pools);
      console.log(`пули → ${copy}`);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
    process.exit(0);
  }
  const started = performance.now();
  try {
    const { checksum, poolsPath } = seedDb({
      level: values.level,
      seed: Number(values.seed),
      today,
      dbPath: values.db,
    });
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(`level=${values.level} seed=${values.seed} today=${today} checksum=${checksum}`);
    console.log(`db=${values.db} pools=${poolsPath} seconds=${seconds}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
