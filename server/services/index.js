import { createExpenseList } from '@spendwise/expense-list';
import { createCategoriesService } from './categories.js';
import { createExpensesService } from './expenses.js';
import { createIdempotency } from './idempotency.js';
import { createReadinessService } from './readiness.js';
import { createReportsService } from './reports.js';

/**
 * Сервіси над переданим сховищем (ADR 007). Сервіс не знає, in-memory воно чи SQLite.
 * @param {{ store: object, logger: import('pino').Logger, now: () => Date }} deps
 */
export function createServices(deps) {
  const all = { ...deps, idempotent: createIdempotency(deps) };
  // Порт бібліотеки списку (ADR 016): ті самі обгорнуті логуванням функції сховища (ADR 009).
  const { store } = deps;
  const port = { withRead: store.withRead, listPage: store.expenses.listPage };
  return {
    expenses: createExpensesService(all),
    expenseList: createExpenseList({ read: port }),
    categories: createCategoriesService(all),
    reports: createReportsService(all),
    readiness: createReadinessService(all),
  };
}
