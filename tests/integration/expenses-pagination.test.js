// GET /expenses сторінками (контракт API, «Список витрат», «Вхідні поля»; ADR 016) на обох сховищах.
import { afterEach, describe, expect, test } from 'bun:test';
import { createTestApp, expectError, STORAGES } from '../helpers/index.js';

// 250 витрат: по 5 на дату, id не монотонні щодо spent_at.
const N = 250;
const day = (n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
const EXPENSES = Array.from({ length: N }, (_, i) => ({
  id: i + 1,
  category_id: 1,
  amount: 1,
  spent_at: day(((i + 1) * 7) % 50),
}));
const FULL = EXPENSES.toSorted((a, b) => b.spent_at.localeCompare(a.spent_at) || b.id - a.id).map(
  (e) => e.id,
);

describe.each(STORAGES)('%s', (storage) => {
  let app;
  let records;
  afterEach(() => app?.close());
  const start = () =>
    ({ app, records } = createTestApp({ storage, seed: { expenses: EXPENSES }, level: 'info' }));
  const get = (url) => app.inject({ method: 'GET', url });
  const ids = (res) => res.json().map((e) => e.id);

  test('перша сторінка: limit за замовчуванням 50, нові спочатку; рядок db operation listPage', async () => {
    start();
    const res = await get('/expenses');
    expect(res.statusCode).toBe(200);
    expect(ids(res)).toEqual(FULL.slice(0, 50));
    const mine = records.filter((r) => r.reqId === res.headers['x-request-id']);
    expect(mine).toContainEqual(
      expect.objectContaining({
        level: 30,
        msg: 'db operation',
        repo: 'expenses',
        method: 'listPage',
        result: { rows: 50 },
      }),
    );
  });

  test('наступна сторінка за курсором останнього елемента; максимальний limit 200', async () => {
    start();
    const first = (await get('/expenses?limit=3')).json();
    expect(first.map((e) => e.id)).toEqual(FULL.slice(0, 3));
    const last = first.at(-1);
    const next = await get(`/expenses?limit=3&before_date=${last.spent_at}&before_id=${last.id}`);
    expect(ids(next)).toEqual(FULL.slice(3, 6));
    expect(ids(await get('/expenses?limit=200'))).toEqual(FULL.slice(0, 200));
  });

  test('повний обхід сторінками по 200: кожна витрата рівно раз; кінець — сторінка коротша за limit', async () => {
    start();
    const seen = [];
    let query = '';
    for (;;) {
      const page = (await get(`/expenses?limit=200${query}`)).json();
      seen.push(...page.map((e) => e.id));
      if (page.length < 200) break;
      const last = page.at(-1);
      query = `&before_date=${last.spent_at}&before_id=${last.id}`;
    }
    expect(seen).toEqual(FULL);
  });

  test.each([
    'limit=0',
    'limit=201',
    'limit=-1',
    'limit=05',
    'limit=1.5',
    'limit=abc',
    'limit=',
    'before_date=2026-02-30&before_id=1',
    'before_date=2026-2-3&before_id=1',
    'before_date=03.02.2026&before_id=1',
    'before_date=2026-11-05&before_id=0',
    'before_date=2026-11-05&before_id=012',
    'before_date=2026-11-05&before_id=9007199254740992',
    'before_date=2026-11-05&before_id=abc',
  ])('400 на невалідний параметр: %s — помилка поля', async (query) => {
    start();
    const body = expectError(expect, await get(`/expenses?${query}`), 400);
    expect(body.error).toMatch(/^(limit|before_date|before_id):/);
  });

  test.each(['before_date=2026-11-05', 'before_id=12', 'limit=10&before_id=12'])(
    '400 на неповну пару курсора: %s',
    async (query) => {
      start();
      expectError(expect, await get(`/expenses?${query}`), 400);
    },
  );

  test.each(['limit=1&limit=2', 'before_date=2026-11-05&before_date=2026-11-04&before_id=1'])(
    '400 на повторений параметр (помилка схеми): %s',
    async (query) => {
      start();
      const body = expectError(expect, await get(`/expenses?${query}`), 400);
      expect(body.error).toBe('Невалідні дані запиту');
    },
  );

  test('невідомі параметри ігноруються; курсор без витрат з такою парою працює', async () => {
    start();
    expect(ids(await get('/expenses?foo=1&limit=2'))).toEqual(FULL.slice(0, 2));
    const res = await get('/expenses?before_date=2999-01-01&before_id=1&limit=1');
    expect(ids(res)).toEqual(FULL.slice(0, 1));
  });
});
