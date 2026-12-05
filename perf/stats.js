// Спільне для server-latency.js і client-latency.js (spec 5.1): один метод перцентилів, ті самі
// вікна сходинок і те саме відкидання прогріву, тож серверні й клієнтські цифри порівнюються.
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

/** spec 5.1: перші 30 с прогону відкидаються. */
export const WARMUP_S = 30;

/**
 * Nearest-rank: p-й перцентиль — елемент з рангом ⌈p/100 × n⌉ (від 1) у відсортованій вибірці;
 * без інтерполяції, тож результат — завжди одне з виміряних значень.
 * @param {Float64Array | number[]} sorted за зростанням
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1];
}

/** p50, p95, p99, max. */
export function latency(values) {
  const sorted = Float64Array.from(values).sort();
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : null,
  };
}

/** `GET`, `/expenses/12?x=1` → `GET /expenses/:id`: без query, числові сегменти — `:id`. */
export function routeTemplate(method, url) {
  const path = url.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id');
  return `${method} ${path}`;
}

/** Рядки файла по одному: логи й points.json k6 бувають сотні МБ. */
export async function* readLines(path) {
  const rl = createInterface({
    input: createReadStream(path),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of rl) yield line;
}

/** summary.json з perf/load.js або `null`, якщо файла немає. */
export const readSummary = (path) =>
  path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;

/**
 * Межі аналізу в мс: прогрів — [start, start + warmup); сходинки — час старту + тривалості,
 * кожна обрізана прогрівом. Без summary старт — час першого запису прогону, сходинок немає.
 * @param {{ start: string, stages: { rate: number, start_s: number, duration_s: number }[] } | null} summary
 * @param {number} firstTime мс, запасний старт
 */
export function windows(summary, warmupS, firstTime) {
  const start = summary?.start ? Date.parse(summary.start) : firstTime;
  const warmupEnd = start + warmupS * 1000;
  const stages = (summary?.stages ?? []).map(({ rate, start_s, duration_s }) => {
    const to = start + (start_s + duration_s) * 1000;
    const from = Math.max(start + start_s * 1000, warmupEnd);
    return { rate, from, to, seconds: Math.max(0, (to - from) / 1000) };
  });
  return { start, warmupEnd, stages };
}

const isError = (status) => !(status >= 200 && status < 300);

/**
 * Записи: `{ route, time, value? , status? , timeout? }` — `value` (мс) для затримки, `status`
 * (число; 0 — немає відповіді) для кодів і помилок. Рахуються лише записи з `time ≥ warmupEnd`.
 */
function group(records) {
  const values = [];
  const codes = {};
  let requests = 0;
  let errors = 0;
  let timeouts = 0;
  for (const r of records) {
    if (r.value !== undefined) values.push(r.value);
    if (r.status === undefined) continue;
    requests++;
    codes[r.status] = (codes[r.status] ?? 0) + 1;
    if (isError(r.status)) errors++;
    if (r.timeout) timeouts++;
  }
  return {
    count: requests || values.length,
    ...latency(values),
    codes,
    error_share: requests ? errors / requests : null,
    timeout_share: requests ? timeouts / requests : null,
  };
}

function byRoute(records) {
  const routes = new Map();
  for (const r of records) {
    if (!routes.has(r.route)) routes.set(r.route, []);
    routes.get(r.route).push(r);
  }
  return Object.fromEntries(
    [...routes].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, group(v)]),
  );
}

/** Загалом і за маршрутом після прогріву; для кожної сходинки — те саме у її вікні. */
export function aggregate(records, win) {
  const kept = records.filter((r) => r.time >= win.warmupEnd);
  return {
    warmup_dropped: records.length - kept.length,
    overall: group(kept),
    routes: byRoute(kept),
    stages: win.stages.map((s) => {
      const inStage = kept.filter((r) => r.time >= s.from && r.time < s.to);
      return {
        rate: s.rate,
        from: iso(s.from),
        to: iso(s.to),
        overall: group(inStage),
        routes: byRoute(inStage),
      };
    }),
  };
}

const ms = (v) => (v === null ? '—' : v.toFixed(1));

/** Таблиця для stdout: маршрут, кількість, перцентилі в мс, коди. */
export function table(title, overall, routes) {
  const rows = [['маршрут', 'n', 'p50', 'p95', 'p99', 'max', 'коди']];
  for (const [name, g] of [...Object.entries(routes), ['загалом', overall]]) {
    rows.push([
      name,
      String(g.count),
      ms(g.p50),
      ms(g.p95),
      ms(g.p99),
      ms(g.max),
      JSON.stringify(g.codes),
    ]);
  }
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const lines = rows.map((r) =>
    r.map((c, i) => (i === 0 ? c.padEnd(width[i]) : c.padStart(width[i]))).join('  '),
  );
  return `${title}\n${lines.join('\n')}\n`;
}

/** Найраніший `time` записів (без spread: записів бувають сотні тисяч). */
export const firstTime = (records) => records.reduce((m, r) => Math.min(m, r.time), Infinity);

/** ISO-рядок або `null` для нескінченних меж (немає записів, вікно без кінця). */
export const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
