// Відповідність адаптерів порту `listPage` (ADR 016; db.md, E1, «Тести, що випливають»): один набір проти обох сховищ.
import { describe, expect, test } from 'bun:test';
import { createTestStore, STORAGES } from '../helpers/index.js';

const N = 1200;
const DATES = 150;
/** Дата з номера дня після 2026-01-01. */
const day = (n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
// 8 витрат на дату; id не монотонні щодо spent_at (37 і 150 взаємно прості).
const EXPENSES = Array.from({ length: N }, (_, i) => ({
  id: i + 1,
  category_id: 1,
  amount: 1,
  spent_at: day(((i + 1) * 37) % DATES),
}));
const byNewest = (a, b) => b.spent_at.localeCompare(a.spent_at) || b.id - a.id;
const FULL = EXPENSES.toSorted(byNewest).map((e) => e.id);
const cursorOf = (e) => ({ spent_at: e.spent_at, id: e.id });

describe.each(STORAGES)('listPage на сховищі %s', (storage) => {
  const setup = () => {
    const { store, db } = createTestStore({ storage, seed: { expenses: EXPENSES } });
    const page = (cursor, limit) => store.withRead(() => store.expenses.listPage(cursor, limit));
    return { store, db, page };
  };

  test('порядок: spent_at DESC, id DESC; не більше limit; поля витрати', async () => {
    const { db, page } = setup();
    expect((await page(null, N + 1)).map((e) => e.id)).toEqual(FULL);
    const first = await page(null, 3);
    expect(first.map((e) => e.id)).toEqual(FULL.slice(0, 3));
    expect(Object.keys(first[0]).sort()).toEqual(
      ['amount', 'category_id', 'created_at', 'description', 'id', 'spent_at'].sort(),
    );
    db?.close();
  });

  test('курсор усередині дати з кількома витратами й курсор, якого вже немає', async () => {
    const { store, db, page } = setup();
    const date = EXPENSES[0].spent_at;
    const sameDate = FULL.filter((id) => EXPENSES[id - 1].spent_at === date);
    expect(sameDate.length).toBe(8);
    const at = FULL.indexOf(sameDate[3]);
    const rest = await page(cursorOf(EXPENSES[sameDate[3] - 1]), 10);
    expect(rest.map((e) => e.id)).toEqual(FULL.slice(at + 1, at + 11));
    expect(rest.slice(0, 4).every((e) => e.spent_at === date)).toBe(true);
    // Витрати з парою курсора вже немає: курсор однаково працює (контракт API).
    await store.withTransaction(() => store.expenses.delete(sameDate[3]));
    const ghost = await page(cursorOf(EXPENSES[sameDate[3] - 1]), 1);
    expect(ghost.map((e) => e.id)).toEqual([sameDate[4]]);
    db?.close();
  });

  test.each([1, 7, 50, 200])(
    'повний обхід сторінками з limit %p: кожна витрата рівно раз і в порядку списку; далі []',
    async (limit) => {
      const { db, page } = setup();
      const seen = [];
      let cursor = null;
      for (;;) {
        const rows = await page(cursor, limit);
        expect(rows.length).toBeLessThanOrEqual(limit);
        seen.push(...rows.map((e) => e.id));
        if (rows.length < limit) break;
        cursor = cursorOf(rows.at(-1));
      }
      expect(seen).toEqual(FULL);
      // Після останньої сторінки (зокрема повної) — порожньо.
      expect(await page(cursorOf(EXPENSES[FULL.at(-1) - 1]), limit)).toEqual([]);
      db?.close();
    },
  );

  test('виклик поза межею — помилка (ADR 007)', () => {
    const { store, db } = setup();
    expect(() => store.expenses.listPage(null, 1)).toThrow(/поза withTransaction/);
    db?.close();
  });
});
