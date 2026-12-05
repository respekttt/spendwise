import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientLatency } from '../../perf/client-latency.js';
import { runLoad, warmupFor } from '../../perf/run-load.js';
import { serverLatency } from '../../perf/server-latency.js';
import { stages } from '../../perf/stages.js';

// Прогрів і --short (spec 5.1; perf/run-load.js): тривалості — зі stages.js, як у load.js.

const dir = mkdtempSync(join(tmpdir(), 'spendwise-perf-warmup-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

const T0 = Date.parse('2026-12-05T10:00:00Z');
const lines = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

test('прогрів за замовчуванням: 30 с, у --short — 5 с; явний має пріоритет', () => {
  expect(warmupFor({ scenario: 'typical', short: false })).toBe(30);
  expect(warmupFor({ scenario: 'growth', short: true })).toBe(5);
  expect(warmupFor({ scenario: 'growth', short: true, warmup: 0 })).toBe(0);
  expect(warmupFor({ scenario: 'peak', short: false })).toBe(30);
  expect(warmupFor({ scenario: 'peak', short: true, warmup: 4 })).toBe(4);
});

test('прогрів ≥ сценарію (peak — першої сходинки) — помилка до k6', async () => {
  expect(() => warmupFor({ scenario: 'routes', short: true, warmup: 30 })).toThrow(
    /прогрів 30 с ≥ тривалості сценарію routes --short \(20 с\)/,
  );
  expect(() => warmupFor({ scenario: 'peak', short: true })).toThrow(/першої сходинки peak/);
  expect(() => warmupFor({ scenario: 'peak', short: false, warmup: 60 })).toThrow(/\(60 с\)/);
  expect(() => warmupFor({ scenario: 'typical', short: false, warmup: Number.NaN })).toThrow();
  // runLoad падає до k6: каталогу результатів немає.
  const run = `warmup-test-${process.pid}`;
  await expect(
    runLoad({ scenario: 'growth', url: 'http://x', run, pools: 'x', short: true, warmup: 30 }),
  ).rejects.toThrow(/прогрів 30 с/);
  expect(existsSync(join('perf', 'results', run))).toBe(false);
});

test('короткий growth з прогрівом 5 с: таблиці клієнта й сервера непорожні; з 30 с — порожні', async () => {
  const summary = { start: new Date(T0).toISOString(), stages: stages('growth', true) };
  const points = [];
  const log = [];
  // 10/с протягом 20 с короткого сценарію; від 5 с (включно) — 151 запит.
  for (let i = 0; i < 200; i++) {
    const time = T0 + 100 + i * 100;
    const tags = { route: 'GET /categories', status: '200' };
    const iso = new Date(time).toISOString();
    points.push(
      { metric: 'http_req_duration', type: 'Point', data: { time: iso, value: 3, tags } },
      { metric: 'http_req_failed', type: 'Point', data: { time: iso, value: 0, tags } },
    );
    log.push(
      { msg: 'incoming request', reqId: `r${i}`, time, req: { method: 'GET', url: '/categories' } },
      {
        msg: 'request completed',
        reqId: `r${i}`,
        bpId: `perf-s-${i}`,
        time,
        responseTime: 2,
        res: { statusCode: 200 },
      },
    );
  }
  const pointsPath = join(dir, 'points.json');
  const logPath = join(dir, 'server.log');
  writeFileSync(pointsPath, lines(points));
  writeFileSync(logPath, lines(log));

  const warmupS = warmupFor({ scenario: 'growth', short: true });
  const client = await clientLatency({ pointsPath, run: 's', summary, warmupS });
  const server = await serverLatency({ logPath, run: 's', summary, warmupS });
  expect(client.overall.count).toBe(151);
  expect(client.routes['GET /categories'].p95).toBe(3);
  expect(server.overall.count).toBe(151);
  expect(server.routes['GET /categories'].p95).toBe(2);

  // Так було до виправлення: 30 с прогріву з'їдали весь 20-секундний прогін.
  const before = await clientLatency({ pointsPath, run: 's', summary, warmupS: 30 });
  expect(before.overall.count).toBe(0);
});
