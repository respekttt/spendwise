// Сценарій k6 (specs/performance.md, розд. 3, 5; ADR 015, «Генератор», «Межа Н2»). Не Node і не Bun:
// запускається лише k6, зазвичай через `bun run perf:load` (додає --out json).
//   SCENARIO=typical|peak|growth|routes|soak  BASE_URL=http://…  RUN=<мітка>  POOLS=<файл .pools.json>
//   ROUTE="GET /expenses" (лише routes)  SHORT=1 — скорочені тривалості для перевірки інструмента
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const { SCENARIO, BASE_URL, RUN, POOLS, ROUTE } = __ENV;
const SHORT = __ENV.SHORT === '1';

/** spec 3.1: маршрут-шаблон → частка, %. */
const MIX = [
  ['GET /expenses', 35],
  ['GET /reports/last-30-days', 25],
  ['GET /categories', 15],
  ['GET /reports/monthly', 5],
  ['POST /expenses', 12],
  ['PUT /expenses/:id', 4],
  ['DELETE /expenses/:id', 2],
  ['PUT /categories/:id', 2],
];

/** spec 3.2. Сходинки Н2 — частота й тривалість, с. */
const PEAK_RATES = [10, 25, 50, 100, 200, 400];
const STEP_S = SHORT ? 5 : 60;
const CONSTANT = {
  typical: { rate: 10, seconds: SHORT ? 20 : 300 },
  growth: { rate: 10, seconds: SHORT ? 20 : 180 },
  routes: { rate: 20, seconds: SHORT ? 20 : 120 },
  soak: { rate: 10, seconds: SHORT ? 20 : 1200 },
};

if (!['peak', ...Object.keys(CONSTANT)].includes(SCENARIO)) {
  throw new Error(`SCENARIO: очікується typical|peak|growth|routes|soak, отримано ${SCENARIO}`);
}
if (!BASE_URL || !RUN || !POOLS) throw new Error('потрібні BASE_URL, RUN і POOLS');
if (SCENARIO === 'routes' && !MIX.some(([route]) => route === ROUTE)) {
  throw new Error(`ROUTE: очікується одне з: ${MIX.map(([r]) => r).join(', ')}`);
}

/** Сходинки прогону: { rate, start_s, duration_s }; для сталих сценаріїв — одна. */
const STAGES =
  SCENARIO === 'peak'
    ? PEAK_RATES.map((rate, i) => ({ rate, start_s: i * STEP_S, duration_s: STEP_S }))
    : [{ rate: CONSTANT[SCENARIO].rate, start_s: 0, duration_s: CONSTANT[SCENARIO].seconds }];
const PLANNED = STAGES.reduce((sum, s) => sum + s.rate * s.duration_s, 0);

// Сервер приймає X-Process-Id лише за цим виразом (server/app.js), інакше підставляє свій reqId,
// і server-latency.js не знайде рядків прогону.
const PROCESS_ID = /^[A-Za-z0-9._:-]{1,64}$/;
if (!PROCESS_ID.test(`perf-${RUN}-${PLANNED}`)) {
  throw new Error(
    `RUN: perf-${RUN}-${PLANNED} не проходить ${PROCESS_ID} (X-Process-Id) — лише [A-Za-z0-9._:-], разом до 64 символів`,
  );
}

const pools = new SharedArray('pools', () => [JSON.parse(open(POOLS))]);

/**
 * Суміш на 100 ітерацій: кожен маршрут рівно стільки разів, скільки його частка, у фіксованому
 * перемішаному порядку. Маршрут — функція номера ітерації, тож номер DELETE без повторів
 * обчислюється з exec.scenario.iterationInTest (ADR 015) і пул DELETE потрібен лише за spec 3.1.
 */
const SLOTS = (() => {
  const slots = MIX.flatMap(([route, share]) => Array(share).fill(route));
  let a = 12345;
  for (let i = slots.length - 1; i > 0; i--) {
    a = (a * 1103515245 + 12345) % 2147483648;
    const j = a % (i + 1);
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return slots;
})();
const DELETE_RANK = SLOTS.map((r, i) =>
  r === 'DELETE /expenses/:id'
    ? SLOTS.slice(0, i).filter((x) => x === 'DELETE /expenses/:id').length
    : -1,
);
const DELETES_PER_BLOCK = DELETE_RANK.filter((r) => r >= 0).length;

const notFound = new Counter('not_found');
const versionChanged = new Counter('version_changed');
const poolExhausted = new Counter('pool_exhausted');

const VUS =
  SCENARIO === 'peak'
    ? { preAllocatedVUs: 500, maxVUs: 2000 }
    : { preAllocatedVUs: 50, maxVUs: 500 };

const scenario =
  SCENARIO === 'peak'
    ? {
        executor: 'ramping-arrival-rate',
        startRate: PEAK_RATES[0],
        timeUnit: '1s',
        // Миттєвий перехід (0 с) і стала частота на всю сходинку.
        stages: PEAK_RATES.flatMap((rate) => [
          { target: rate, duration: '0s' },
          { target: rate, duration: `${STEP_S}s` },
        ]),
        ...VUS,
      }
    : {
        executor: 'constant-arrival-rate',
        rate: CONSTANT[SCENARIO].rate,
        timeUnit: '1s',
        duration: `${CONSTANT[SCENARIO].seconds}s`,
        ...VUS,
      };

export const options = {
  scenarios: { [SCENARIO]: scenario },
  summaryTrendStats: ['p(50)', 'p(95)', 'p(99)', 'max'],
  // Аварійна зупинка лише для peak (spec 5.2): поріг k6 — умова успіху.
  thresholds:
    SCENARIO === 'peak'
      ? {
          http_req_failed: [{ threshold: 'rate<0.05', abortOnFail: true }],
          dropped_iterations: [
            { threshold: `count<${Math.round(PLANNED * 0.05)}`, abortOnFail: true },
          ],
        }
      : {},
};

const TIMEOUT = '5s'; // spec 5.1: тайм-аут — помилка, а не повільний запит

function get(path) {
  const res = http.get(`${BASE_URL}${path}`, { timeout: TIMEOUT });
  if (res.status !== 200) throw new Error(`GET ${path}: ${res.status} ${res.body}`);
  return res.body;
}

export function setup() {
  const version = get('/version');
  const { to } = JSON.parse(get('/reports/last-30-days'));
  const categories = JSON.parse(get('/categories'));
  const names = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  // Після setup() починається сценарій: від цього моменту рахуються вікна сходинок.
  return { version, to, names, start: new Date().toISOString() };
}

const pick = (array) => array[Math.floor(Math.random() * array.length)];
const amount = () => Math.round((10 + Math.random() * 490) * 100) / 100;

function daysBefore(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

function monthBefore(date, months) {
  const [y, m] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) - months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function expenseBody(data) {
  const pool = pools[0];
  return JSON.stringify({
    category_id: pick([...pool.categories, pool.other]),
    amount: amount(),
    description: 'perf-load',
    spent_at: daysBefore(data.to, Math.floor(Math.random() * 30)),
  });
}

function stageOf() {
  const elapsed = (Date.now() - exec.scenario.startTime) / 1000;
  return String(PEAK_RATES[Math.min(PEAK_RATES.length - 1, Math.floor(elapsed / STEP_S))]);
}

export default function (data) {
  const n = exec.scenario.iterationInTest;
  const slot = n % SLOTS.length;
  const route = SCENARIO === 'routes' ? ROUTE : SLOTS[slot];
  const pool = pools[0];
  const tags = { route, name: route };
  if (SCENARIO === 'peak') tags.stage = stageOf();
  const params = {
    timeout: TIMEOUT,
    tags,
    responseType: 'none',
    headers: { 'X-Process-Id': `perf-${RUN}-${n}` },
  };

  // Content-Type лише з тілом: DELETE з application/json і порожнім тілом Fastify відхиляє 400.
  if (/^(POST|PUT) /.test(route)) params.headers['Content-Type'] = 'application/json';
  let res;
  switch (route) {
    case 'GET /expenses':
      res = http.get(`${BASE_URL}/expenses`, params);
      break;
    case 'GET /reports/last-30-days':
      res = http.get(`${BASE_URL}/reports/last-30-days`, params);
      break;
    case 'GET /categories':
      res = http.get(`${BASE_URL}/categories`, params);
      break;
    case 'GET /reports/monthly':
      res = http.get(
        `${BASE_URL}/reports/monthly?month=${monthBefore(data.to, Math.floor(Math.random() * 12))}`,
        params,
      );
      break;
    case 'POST /expenses':
      params.headers['Idempotency-Key'] = `perf-${RUN}-${n}`;
      res = http.post(`${BASE_URL}/expenses`, expenseBody(data), params);
      break;
    case 'PUT /expenses/:id':
      res = http.put(`${BASE_URL}/expenses/${pick(pool.put)}`, expenseBody(data), params);
      break;
    case 'DELETE /expenses/:id': {
      const index =
        SCENARIO === 'routes'
          ? n
          : Math.floor(n / SLOTS.length) * DELETES_PER_BLOCK + DELETE_RANK[slot];
      // Повтор id дав би 404 — помилку генератора; тому вичерпаний пул зупиняє прогін.
      if (index >= pool.delete.length) {
        poolExhausted.add(1);
        exec.test.abort(`пул DELETE вичерпано: ${pool.delete.length} id, потрібен #${index + 1}`);
      }
      res = http.del(`${BASE_URL}/expenses/${pool.delete[index]}`, null, params);
      break;
    }
    case 'PUT /categories/:id': {
      const id = pick(pool.categories);
      const body = JSON.stringify({
        name: data.names[id],
        limit_amount: (10 + Math.floor(Math.random() * 190)) * 100,
      });
      res = http.put(`${BASE_URL}/categories/${id}`, body, params);
      break;
    }
  }
  if (res.status === 404) notFound.add(1, tags);
}

export function teardown(data) {
  const res = http.get(`${BASE_URL}/version`, { timeout: TIMEOUT });
  // Без відповіді версію наприкінці не перевірено — так само недійсний.
  const version = res.status === 200 ? res.body : `немає відповіді (${res.status} ${res.error})`;
  if (version !== data.version) {
    versionChanged.add(1);
    console.error(`GET /version наприкінці: ${data.version} → ${version}; прогін недійсний`);
  }
}

const count = (data, metric) => data.metrics[metric]?.values.count ?? 0;

export function handleSummary(data) {
  const setup = data.setup_data ?? {};
  const invalid = [];
  if (!setup.version) invalid.push('setup() не виконався: версії й часу старту немає');
  if (count(data, 'version_changed') > 0)
    invalid.push('GET /version наприкінці інший або без відповіді');
  if (count(data, 'pool_exhausted') > 0) invalid.push('пул DELETE вичерпано, прогін зупинено');
  if (count(data, 'not_found') > 0) invalid.push(`404: ${count(data, 'not_found')}`);
  // Н2: пропущені до межі визначаються по сходинках після прогону (client-latency.js).
  if (SCENARIO !== 'peak' && count(data, 'dropped_iterations') > 0) {
    invalid.push(`dropped_iterations: ${count(data, 'dropped_iterations')}`);
  }
  const summary = {
    run: RUN,
    scenario: SCENARIO,
    route: SCENARIO === 'routes' ? ROUTE : null,
    short: SHORT,
    level: pools[0].level,
    seed: pools[0].seed,
    seed_today: pools[0].today,
    base_url: BASE_URL,
    version: setup.version ?? null,
    start: setup.start ?? null,
    end: new Date().toISOString(),
    stages: STAGES,
    planned_iterations: PLANNED,
    iterations: count(data, 'iterations'),
    dropped_iterations: count(data, 'dropped_iterations'),
    not_found: count(data, 'not_found'),
    valid: invalid.length === 0,
    invalid,
    metrics: data.metrics,
  };
  const line = (metric) => {
    const v = data.metrics[metric]?.values;
    return v ? `${metric}: ${JSON.stringify(v)}\n` : '';
  };
  return {
    [`perf/results/${RUN}/summary.json`]: JSON.stringify(summary, null, 2),
    stdout: `\n${SCENARIO} ${RUN}: версія ${summary.version}, ${summary.start} → ${summary.end}\n${line('http_req_duration')}${line('http_req_failed')}${line('http_reqs')}${line('dropped_iterations')}заплановано ітерацій ${PLANNED}, виконано ${summary.iterations}; ${summary.valid ? 'прогін дійсний' : `НЕДІЙСНИЙ: ${invalid.join('; ')}`}\n`,
  };
}
