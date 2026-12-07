import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { clientLatency } from '../../perf/client-latency.js';
import { serverLatency } from '../../perf/server-latency.js';
import { latency, percentile, routeTemplate } from '../../perf/stats.js';
import { createApp } from '../../server/app.js';
import { createLogger } from '../../server/logger.js';
import { createMemoryStore } from '../../server/repositories/memory/index.js';

// perf/stats.js, server-latency.js, client-latency.js (spec 5.1; ADR 015, «Затримка сервера»).

const dir = mkdtempSync(join(tmpdir(), 'spendwise-perf-latency-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

const T0 = Date.parse('2026-12-05T10:00:00Z');
const lines = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

describe('stats.js', () => {
  test('nearest-rank: ранг ⌈p/100 × n⌉, без інтерполяції', () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i); // 100…1, невідсортовані
    expect(latency(values)).toEqual({ p50: 50, p95: 95, p99: 99, max: 100 });
    expect(latency([7])).toEqual({ p50: 7, p95: 7, p99: 7, max: 7 });
    expect(percentile(Float64Array.from([1, 2, 3, 4]), 50)).toBe(2);
    expect(percentile(Float64Array.from([1, 2, 3, 4]), 51)).toBe(3);
    expect(latency([])).toEqual({ p50: null, p95: null, p99: null, max: null });
  });

  test('шаблон маршруту: числові id → :id, без query', () => {
    expect(routeTemplate('PUT', '/expenses/12')).toBe('PUT /expenses/:id');
    expect(routeTemplate('GET', '/reports/monthly?month=2026-10')).toBe('GET /reports/monthly');
    expect(routeTemplate('GET', '/expenses')).toBe('GET /expenses');
    expect(routeTemplate('DELETE', '/categories/3?x=1')).toBe('DELETE /categories/:id');
  });
});

describe('server-latency.js', () => {
  test('справжній лог createApp: лише запити прогону, маршрути — шаблони, кількості збігаються', async () => {
    const logPath = join(dir, 'app.log');
    const dest = pino.destination({ dest: logPath, sync: true });
    const app = createApp({ store: createMemoryStore(), logger: createLogger({ stream: dest }) });
    const send = (method, url, processId) =>
      app.inject({ method, url, headers: processId ? { 'x-process-id': processId } : {} });
    await send('GET', '/expenses', 'perf-t-1');
    await send('GET', '/expenses', 'perf-t-2');
    await send('GET', '/reports/monthly?month=2026-01', 'perf-t-3');
    await send('DELETE', '/expenses/999999', 'perf-t-4');
    await send('GET', '/categories', 'perf-t-5');
    await send('GET', '/expenses'); // без мітки — свій reqId
    await send('GET', '/expenses', 'perf-other-1'); // інший прогін
    await send('GET', '/expenses', 'perf-t'); // без номера: префікс perf-t- не збігається
    await app.close();
    dest.flushSync();
    writeFileSync(logPath, 'не JSON: рядок Docker\n', { flag: 'a' });

    const result = await serverLatency({ logPath, run: 't', warmupS: 0 });
    expect(result.non_json).toBe(1);
    expect(result.completed).toBe(5);
    expect(result.unmatched).toBe(0);
    expect(result.overall.count).toBe(5);
    expect(Object.keys(result.routes)).toEqual([
      'DELETE /expenses/:id',
      'GET /categories',
      'GET /expenses',
      'GET /reports/monthly',
    ]);
    expect(result.routes['GET /expenses'].count).toBe(2);
    expect(result.routes['DELETE /expenses/:id'].codes).toEqual({ 404: 1 });
    expect(result.overall.codes).toEqual({ 200: 4, 404: 1 });
    expect(result.overall.p50).toBeGreaterThan(0);
  });

  test('складений лог: відомі перцентилі, рядки прогріву й чужі не враховуються, вікна сходинок', async () => {
    const records = [];
    // Перемежовані incoming/completed різних запитів: зв'язок лише через reqId.
    for (let i = 1; i <= 100; i++) {
      records.push({
        msg: 'incoming request',
        reqId: `r${i}`,
        time: T0,
        req: { method: 'GET', url: `/expenses/${i}?a=b` },
      });
    }
    for (let i = 100; i >= 1; i--) {
      // Перші 50 — у сходинці 10/с (30–60 с), решта — у 20/с (60–90 с).
      const time = T0 + (i <= 50 ? 31_000 : 61_000);
      records.push({
        msg: 'request completed',
        reqId: `r${i}`,
        bpId: `perf-x-${i}`,
        time,
        responseTime: i,
        res: { statusCode: i === 100 ? 500 : 200 },
      });
    }
    // Прогрів: великі значення в перші 30 с.
    records.push({
      msg: 'incoming request',
      reqId: 'w',
      bpId: 'perf-x-0',
      time: T0,
      req: { method: 'GET', url: '/expenses/1' },
    });
    records.push({
      msg: 'request completed',
      reqId: 'w',
      bpId: 'perf-x-0',
      time: T0 + 29_999,
      responseTime: 9999,
      res: { statusCode: 200 },
    });
    const logPath = join(dir, 'made.log');
    writeFileSync(logPath, lines(records));
    const summary = {
      start: new Date(T0).toISOString(),
      stages: [
        { rate: 10, start_s: 0, duration_s: 60 },
        { rate: 20, start_s: 60, duration_s: 60 },
      ],
    };

    const result = await serverLatency({ logPath, run: 'x', summary });
    expect(result.warmup_dropped).toBe(1);
    expect(result.routes['GET /expenses/:id']).toMatchObject({
      count: 100,
      p50: 50,
      p95: 95,
      p99: 99,
      max: 100,
    });
    expect(result.overall.error_share).toBe(0.01);
    expect(result.stages.map((s) => [s.rate, s.from, s.overall.count, s.overall.p95])).toEqual([
      [10, '2026-12-05T10:00:30.000Z', 50, 48],
      [20, '2026-12-05T10:01:00.000Z', 50, 98],
    ]);
  });
});

describe('client-latency.js', () => {
  const point = (metric, time, value, tags = {}) => ({
    metric,
    type: 'Point',
    data: { time: new Date(time).toISOString(), value, tags },
  });

  test('складений points.json: перцентилі, помилки й тайм-аути, частота й пропущені по сходинках', async () => {
    const records = [
      { metric: 'http_req_duration', type: 'Metric', data: { name: 'http_req_duration' } },
    ];
    // setup(): без тегу route — не враховується.
    records.push(
      point('http_req_duration', T0 + 40_000, 5000),
      point('http_req_failed', T0 + 40_000, 0, { status: '200' }),
    );
    for (let i = 1; i <= 20; i++) {
      const time = T0 + 30_000 + i * 1000; // 31–50 с: сходинка 10/с
      const timeout = i === 20;
      const tags = {
        route: 'GET /categories',
        stage: '10',
        status: timeout ? '0' : i === 19 ? '503' : '200',
        ...(timeout ? { error_code: '1050' } : {}),
      };
      records.push(
        point('http_req_duration', time, i, tags),
        point('http_req_failed', time, i >= 19 ? 1 : 0, tags),
        point('iterations', time, 1),
      );
    }
    // Прогрів: не враховується ні в затримці, ні в частоті.
    records.push(
      point('http_req_duration', T0 + 1000, 9999, { route: 'GET /categories' }),
      point('iterations', T0 + 1000, 1),
    );
    // Сходинка 20/с (60–120 с): 30 виконано, 10 пропущено.
    for (let i = 0; i < 30; i++) records.push(point('iterations', T0 + 61_000 + i * 1000, 1));
    for (let i = 0; i < 10; i++)
      records.push(point('dropped_iterations', T0 + 90_000 + i * 100, 1));
    const pointsPath = join(dir, 'points.json');
    writeFileSync(pointsPath, lines(records));
    const summary = {
      start: new Date(T0).toISOString(),
      stages: [
        { rate: 10, start_s: 0, duration_s: 60 },
        { rate: 20, start_s: 60, duration_s: 60 },
      ],
    };

    const result = await clientLatency({ pointsPath, run: 'c', summary });
    expect(result.warmup_dropped).toBe(1);
    expect(result.routes['GET /categories']).toMatchObject({
      count: 20,
      p50: 10,
      p95: 19,
      p99: 20,
      max: 20,
    });
    expect(result.routes['GET /categories'].codes).toEqual({ 0: 1, 200: 18, 503: 1 });
    expect(result.overall.error_share).toBe(0.1);
    expect(result.overall.timeout_share).toBe(0.05);
    expect(result.stages[0].overall.count).toBe(20);
    expect(result.stages[1].overall.count).toBe(0);
    expect(result.throughput).toEqual([
      expect.objectContaining({
        rate: 10,
        iterations: 20,
        dropped_iterations: 0,
        achieved_rate: 20 / 30,
      }),
      expect.objectContaining({
        rate: 20,
        iterations: 30,
        dropped_iterations: 10,
        dropped_share: 0.25,
        achieved_rate: 0.5,
        achieved_share: 0.025,
      }),
    ]);
  });
});
