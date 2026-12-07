// Бібліотека списку з фальшивим портом (ADR 016, «Тести»): інтеграційний рівень, бо unit — лише server/core/ (ADR 011).
import { describe, expect, test } from 'bun:test';
import {
  createExpenseList,
  DEFAULT_LIMIT,
  ListQueryError,
  MAX_LIMIT,
  parseListQuery,
} from '@spendwise/expense-list';

/** Порт, що записує виклики; `listPage` повертає `rows`. */
function fakePort(rows = []) {
  const calls = [];
  let inside = false;
  return {
    calls,
    port: {
      async withRead(fn) {
        calls.push(['withRead']);
        inside = true;
        try {
          return fn();
        } finally {
          inside = false;
        }
      },
      listPage(cursor, limit) {
        calls.push(['listPage', cursor, limit, inside]);
        return rows;
      },
    },
  };
}

const CURSOR = { before_date: '2026-11-05', before_id: '12' };

describe('parseListQuery (контракт API, «Вхідні поля»)', () => {
  test('limit: за замовчуванням 50, допустимі 1–200', () => {
    expect(DEFAULT_LIMIT).toBe(50);
    expect(MAX_LIMIT).toBe(200);
    expect(parseListQuery({})).toEqual({ limit: 50, cursor: null });
    for (const [value, limit] of [
      ['1', 1],
      ['7', 7],
      ['50', 50],
      ['200', 200],
    ]) {
      expect(parseListQuery({ limit: value }).limit).toBe(limit);
    }
  });

  test.each(['0', '201', '-1', '05', '1.5', 'abc', '', '+1', ' 1', '1e2'])(
    'limit=%p → ListQueryError з назвою поля',
    (limit) => {
      expect(() => parseListQuery({ limit })).toThrow(ListQueryError);
      expect(() => parseListQuery({ limit })).toThrow(/^limit:/);
    },
  );

  test('курсор: { spent_at, id } з числовим id; дата з today не порівнюється', () => {
    expect(parseListQuery(CURSOR)).toEqual({
      limit: 50,
      cursor: { spent_at: '2026-11-05', id: 12 },
    });
    expect(parseListQuery({ before_date: '2999-12-31', before_id: '9007199254740991' })).toEqual({
      limit: 50,
      cursor: { spent_at: '2999-12-31', id: 9007199254740991 },
    });
    expect(parseListQuery({ ...CURSOR, before_date: '2024-02-29' }).cursor.spent_at).toBe(
      '2024-02-29',
    );
  });

  test.each(['2026-02-30', '2026-2-3', '03.02.2026', '2026-13-01', '2025-02-29', ''])(
    'before_date=%p → ListQueryError',
    (before_date) => {
      expect(() => parseListQuery({ ...CURSOR, before_date })).toThrow(/^before_date:/);
    },
  );

  test.each(['0', '-1', '012', '1.5', 'abc', '', '9007199254740992', '99999999999999999999'])(
    'before_id=%p → ListQueryError',
    (before_id) => {
      expect(() => parseListQuery({ ...CURSOR, before_id })).toThrow(/^before_id:/);
    },
  );

  test('неповна пара курсора → ListQueryError, що називає відсутнє поле', () => {
    expect(() => parseListQuery({ before_date: '2026-11-05' })).toThrow(/^before_id:/);
    expect(() => parseListQuery({ before_id: '12' })).toThrow(/^before_date:/);
    expect(() => parseListQuery({ limit: '10', before_id: '12' })).toThrow(ListQueryError);
  });

  test('не рядок (повторений параметр — масив) → ListQueryError; невідомі параметри ігноруються', () => {
    expect(() => parseListQuery({ limit: ['1', '2'] })).toThrow(/^limit:/);
    expect(() => parseListQuery({ ...CURSOR, before_id: ['1', '2'] })).toThrow(/^before_id:/);
    expect(parseListQuery({ foo: 'bar', limit: '3' })).toEqual({ limit: 3, cursor: null });
  });
});

describe('createExpenseList: page', () => {
  test('рівно один withRead з одним listPage усередині; результат порту як є', async () => {
    const rows = [{ id: 1 }];
    const { port, calls } = fakePort(rows);
    expect(await createExpenseList({ read: port }).page({})).toBe(rows);
    expect(calls).toEqual([['withRead'], ['listPage', null, 50, true]]);
  });

  test('курсор і limit передаються в порт розібраними', async () => {
    const { port, calls } = fakePort();
    await createExpenseList({ read: port }).page({ ...CURSOR, limit: '7' });
    expect(calls).toEqual([
      ['withRead'],
      ['listPage', { spent_at: '2026-11-05', id: 12 }, 7, true],
    ]);
  });

  test('невалідний query → ListQueryError до будь-якого виклику порту', async () => {
    for (const query of [
      { limit: '0' },
      { before_date: '2026-11-05' },
      { ...CURSOR, before_id: 'x' },
    ]) {
      const { port, calls } = fakePort();
      await expect(createExpenseList({ read: port }).page(query)).rejects.toThrow(ListQueryError);
      expect(calls).toEqual([]);
    }
  });
});
