// Контракт бібліотеки (ADR 016): лише типи й інтерфейси, без виконуваного коду.

/** `YYYY-MM-DD` (контракт API, «Вхідні поля»). */
export type IsoDate = string;
/** Витрата (контракт API, «Відповіді»). */
export interface Expense {
  id: number;
  category_id: number;
  amount: number;
  description: string;
  spent_at: IsoDate;
  created_at: string;
}
/** Позиція в списку: елементи строго після пари (spent_at, id) у порядку spent_at DESC, id DESC. */
export interface Cursor {
  spent_at: IsoDate;
  id: number;
}
/** Вхід бібліотеки: усе, що їй потрібно від сховища. */
export interface ExpenseListPort {
  /** Межа читання (ADR 007): `fn` синхронна, всередині — виклики `listPage`. */
  withRead<T>(fn: () => T): Promise<T>;
  /** Не більше `limit` витрат після `cursor` (`null` — з початку), у порядку списку (контракт API, «Список витрат»). */
  listPage(cursor: Cursor | null, limit: number): Expense[];
}
export interface ExpenseListDeps {
  read: ExpenseListPort;
}
/** Розібрані query-параметри `GET /expenses`. */
export interface ListQuery {
  cursor: Cursor | null;
  limit: number;
}
/** Публічний API бібліотеки. */
export interface ExpenseList {
  /** `query` — `request.query` як є (рядки); невалідний → `ListQueryError` до звернення до порту. */
  page(query: Record<string, unknown>): Promise<Expense[]>;
}
