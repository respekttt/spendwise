import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runCheck } from '../../scripts/blue-green-check.js';
import { createApp } from '../../server/app.js';
import { createMemoryStore } from '../../server/repositories/memory/index.js';

// scripts/blue-green-check.js (spec ci-cd, сценарій 5) проти createApp на справжньому порту,
// без деплою: SHA не змінюється, тож shaChangedOnce — єдина умова, що не виконується.

let app;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(configure = () => {}, seed = {}) {
  app = createApp({ store: createMemoryStore({ seed }), version: 'abc1234' });
  configure(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  return `http://127.0.0.1:${app.server.address().port}`;
}

test('без деплою: усі GET — 200, SHA один, кожен POST — рівно один запис', async () => {
  const report = await runCheck({ url: await start(), seconds: 2 });

  expect(Object.keys(report.get.codes)).toEqual(['200']);
  expect(report.get.codes['200']).toBeGreaterThanOrEqual(8); // ~10 за 2 с з кроком 200 мс
  expect(report.get.changes.map((c) => c.sha)).toEqual(['abc1234']);
  expect(report.post.sent).toBeGreaterThanOrEqual(2);
  expect(report.post.codes).toEqual({ 201: report.post.sent });
  expect(report.notOnce).toEqual([]);
  expect(report.checks).toEqual({
    getOnly200: true,
    shaChangedOnce: false,
    shaNotReturned: true,
    postOnly201or503: true,
    postNoUnexpected: true,
    expensesExactlyOnce: true,
  });
  expect(report.ok).toBe(false);
});

test('GET /expenses гортається сторінками по 200 до кінця: записи прогону знайдено за 450 чужими', async () => {
  const urls = [];
  // Чужі витрати — новіші за записи прогону, тож ті лежать на останній сторінці.
  const expenses = Array.from({ length: 450 }, (_, i) => ({
    id: i + 1,
    category_id: 1,
    amount: 1,
    spent_at: '2999-01-01',
  }));
  const url = await start(
    (a) =>
      a.addHook('onRequest', async (request) => {
        if (request.method === 'GET' && request.url.startsWith('/expenses')) urls.push(request.url);
      }),
    { expenses },
  );
  const report = await runCheck({ url, seconds: 1 });

  expect(urls).toEqual([
    '/expenses?limit=200',
    '/expenses?limit=200&before_date=2999-01-01&before_id=251',
    '/expenses?limit=200&before_date=2999-01-01&before_id=51',
  ]);
  expect(report.post.sent).toBeGreaterThanOrEqual(1);
  expect(report.notOnce).toEqual([]);
  expect(report.checks.expensesExactlyOnce).toBe(true);
});

test('503 з Retry-After → повтор з тим самим ключем, запис рівно один', async () => {
  const seen = new Set();
  const url = await start((a) =>
    // Перший POST з кожним ключем отримує 503, як за SQLITE_BUSY (ADR 010).
    a.addHook('onRequest', async (request, reply) => {
      const key = request.headers['idempotency-key'];
      if (request.method !== 'POST' || seen.has(key)) return;
      seen.add(key);
      return reply.code(503).header('retry-after', '1').send({ error: 'busy' });
    }),
  );
  const report = await runCheck({ url, seconds: 1 });

  expect(report.post.sent).toBeGreaterThanOrEqual(1);
  expect(report.post.codes).toEqual({ 201: report.post.sent, 503: report.post.sent });
  expect(seen.size).toBe(report.post.sent);
  expect(report.checks.expensesExactlyOnce).toBe(true);
  expect(report.checks.postOnly201or503).toBe(true);
});

test('скрипт імпортує лише node:* і bun:* — не server/', () => {
  const source = readFileSync(
    new URL('../../scripts/blue-green-check.js', import.meta.url),
    'utf8',
  );
  const specifiers = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  expect(specifiers.length).toBeGreaterThan(0);
  expect(specifiers.filter((s) => !/^(node|bun):/.test(s))).toEqual([]);
});
