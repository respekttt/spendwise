// Публічна точка входу `@spendwise/expense-list` (ADR 016). Залежність — лише порт `read`.
import type { Cursor, ExpenseList, ExpenseListDeps, ListQuery } from './contract.ts';

export type {
  Cursor,
  Expense,
  ExpenseList,
  ExpenseListDeps,
  ExpenseListPort,
  IsoDate,
  ListQuery,
} from './contract.ts';

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

/** Невалідний query-параметр `GET /expenses`; текст називає поле (контракт API, «Загальні правила»). */
export class ListQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ListQueryError';
  }
}

// Лише цифри без знака й провідних нулів (контракт API, «Вхідні поля»).
const DIGITS = /^[1-9]\d*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Реальна дата: свій дубль `core/validation.js` заради незалежності від `server/` (ADR 016). */
function isRealDate(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  // `2026-13-01` → NaN; `2026-02-30` розбирається як 2026-03-02 — ловить порівняння.
  return DATE.test(value) && !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

function parseLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== 'string' || !DIGITS.test(value) || Number(value) > MAX_LIMIT) {
    throw new ListQueryError(`limit: очікується ціле число від 1 до ${MAX_LIMIT}`);
  }
  return Number(value);
}

function parseCursor(date: unknown, id: unknown): Cursor | null {
  if (date === undefined && id === undefined) return null;
  if (date === undefined) throw new ListQueryError('before_date: передається разом з before_id');
  if (id === undefined) throw new ListQueryError('before_id: передається разом з before_date');
  if (typeof date !== 'string' || !isRealDate(date)) {
    throw new ListQueryError('before_date: очікується реальна дата у форматі YYYY-MM-DD');
  }
  if (typeof id !== 'string' || !DIGITS.test(id) || Number(id) > Number.MAX_SAFE_INTEGER) {
    throw new ListQueryError(
      `before_id: очікується додатне ціле число до ${Number.MAX_SAFE_INTEGER}`,
    );
  }
  return { spent_at: date, id: Number(id) };
}

/** Розбір `request.query` (рядки) за контрактом API, «Вхідні поля»: `limit`, `before_date`, `before_id`. */
export function parseListQuery(query: Record<string, unknown>): ListQuery {
  return {
    limit: parseLimit(query.limit),
    cursor: parseCursor(query.before_date, query.before_id),
  };
}

/** Сторінка списку: розбір, потім рівно один `withRead` з одним `listPage`. */
export function createExpenseList({ read }: ExpenseListDeps): ExpenseList {
  return {
    async page(query) {
      const { cursor, limit } = parseListQuery(query);
      return read.withRead(() => read.listPage(cursor, limit));
    },
  };
}
