# ADR 016: Модуль звітів — межа, впровадження залежностей через вузький порт, контракт на TypeScript

- **Status:** Proposed
- **Date:** 2026-12-07
- **Related spec:** `specs/api-contract.md` («Звіт за 30 днів», «Місячний звіт»), `specs/db.md` (R1, R2), `specs/performance.md` (Out of Scope: «межа модуля й DI — ADR 016»)
- **Related ADR:** 004, 007, 009, 011, 015

## Context

Друга половина Завдання 5 — винести один модуль з чіткою межею, передавати йому залежності ззовні (DI) і описати його контракт на TypeScript.

Як зараз (`task5`, `ce300f6`):

- **Звіти розкидані по шарах ADR 007:** `server/routes/reports.js` (два маршрути), `server/services/reports.js` (25 рядків), чисті функції `server/core/reports.js`, методи репозиторіїв `expenses.totalsByCategory` і `categories.limitsWithSpent` у `memory/` і `sqlite/`.
- **Сервіс отримує все сховище:** `createReportsService({ store })` бачить `store.expenses`, `store.categories`, `store.withRead`, `store.withTransaction`, `store.idempotencyKeys`, хоча потрібні йому два методи читання й межа читання. Залежність ширша, ніж використання, і з коду цього не видно.
- **DI уже є, але неявний:** `createApp({ store, now, logger, … })` → `createServices(deps)` → фабрики сервісів. Контейнера немає, залежності — аргументи фабрик. Контрактів, крім JSDoc, немає.
- **`core/reports.js` спільний:** `limitWarning` і `last30Days` використовують сервіси витрат і категорій, а `tests/unit/` і мутаційне тестування (ADR 011) охоплюють саме `server/core/`.
- **Тест меж шарів** (`tests/integration/layers.test.js`) сканує лише файли `.js`: файл `.ts` для нього невидимий.
- **TypeScript:** Bun виконує `.ts` без збирання, але типів не перевіряє; Biome форматує й лінтує TS, але типів теж не перевіряє. Перевірка типів — лише `tsc`.
- **Звіти за результатами вимірювань** (`docs/performance-report.md`) не є боттлнеком: R1, R2 ідуть індексом і не залежать від `N`. Отже, винесення не змішується з оптимізацією, і поведінка має лишитися точно тією самою.

## Decision Drivers

- **Межа видна й перевіряється тестом,** а не домовленістю.
- **Модуль залежить від найвужчого інтерфейсу,** який йому справді потрібен.
- **Поведінка й контракт API не змінюються:** усі наявні тести проходять без змін очікувань.
- **Контракт на TypeScript перевіряється,** а не лише документує.
- **Мінімум залежностей** (ADR 004) і без зміни правил рівнів тестів і мутацій (ADR 011).

## Considered Options

### Який модуль

1. **Звіти.** Лише читання, два маршрути, два методи репозиторію, повне unit-покриття чистих функцій. Межа природна: «дай суми за період — отримаєш звіт».
2. **Ідемпотентність.** Добре ізольована, але пронизує запис витрат і категорій транзакцією: межа пройшла б посеред `withTransaction`, і модуль мусив би знати про транзакції сховища.
3. **Витрати.** Найбільший шматок, але пов'язаний з категоріями (`moveAll`, «Інше»), ідемпотентністю й `warning`: межа вийшла б широкою.

### Що входить у модуль

1. **Сервіс + порт + контракт; чисті функції лишаються в `core/`.** `core/reports.js` спільний з витратами й категоріями, і на ньому тримаються unit-рівень і мутації.
2. **Перенести й `core/reports.js` у модуль.** Модуль «повніший», але витрати й категорії імпортували б нутрощі модуля (`limitWarning`), а правило «unit лише `server/core/`» і `mutate` Stryker довелося б переписати.

### Як передавати залежності

1. **Ручне впровадження через фабрику з вузьким портом.** `createReportsModule({ read })`, де `read` — об'єкт з трьома методами. Адаптер «сховище → порт» — у місці збирання (`services/index.js`). Без бібліотек.
2. **DI-контейнер** (awilix, tsyringe). Реєстрація й розв'язання за іменами; tsyringe ще й вимагає декораторів і метаданих. Для одного модуля з однією залежністю — нова залежність і магія, яка ховає те, що ручна фабрика показує.
3. **Лишити `{ store }`.** Нічого не змінювати — межа так і лишиться невидимою.

### TypeScript

1. **Увесь модуль на TS:** `contract.ts` (типи) і `index.ts` (реалізація); перевірка `tsc --noEmit` лише для модуля; решта коду — JS як є.
2. **Контракт `contract.ts`, реалізація JS з JSDoc і `// @ts-check`.** Менше TS, але типи з `.ts` у JSDoc незручні, і реалізація фактично однаково перевіряється `tsc`.
3. **Лише `.d.ts` без перевірки.** Документація, яка може розійтися з кодом непомітно.

## Decision

**Модуль звітів** (варіант 1), у `server/modules/reports/`:

| Файл | Що в ньому |
|---|---|
| `contract.ts` | лише типи й інтерфейси, без коду: `ReportsReadPort` (вхід), `Last30DaysReport`, `MonthlyReport`, `CategoryTotal`, `LimitState` (вихід), `ReportsModule` (публічний API), `ReportsDeps` |
| `index.ts` | `createReportsModule(deps: ReportsDeps): ReportsModule` — та сама логіка, що зараз у `services/reports.js`; імпортує типи з `contract.ts` і чисті функції з `server/core/` |

Чисті функції лишаються в `server/core/reports.js` (варіант 1): модуль — їхній споживач, як і сервіси витрат і категорій.

**Порт** (вхід модуля) — рівно те, що модуль використовує:

```ts
export interface ReportsReadPort {
  withRead<T>(fn: () => T): Promise<T>;
  totalsByCategory(from: IsoDate, to: IsoDate): CategoryTotalRow[];
  limitsWithSpent(from: IsoDate, to: IsoDate): LimitRow[];
}
export interface ReportsDeps { read: ReportsReadPort }
export interface ReportsModule {
  last30Days(input: { today: IsoDate }): Promise<Last30DaysReport>;
  monthly(month: string, input: { today: IsoDate }): Promise<MonthlyReport>;
}
```

(`IsoDate` — `string` з коментарем формату; точні поля рядків і звітів — з контракту API й `specs/db.md`, R1, R2.)

**DI** (варіант 1): `server/services/index.js` будує порт зі сховища — `{ withRead: store.withRead, totalsByCategory: store.expenses.totalsByCategory, limitsWithSpent: store.categories.limitsWithSpent }` з прив'язкою `this`, як потрібно репозиторіям, — і передає його `createReportsModule`. Результат лишається під ключем `reports` у `createServices`, тож маршрути й `createApp` не змінюються. `services/reports.js` видаляється. Модуль не знає ні про `store`, ні про SQLite чи in-memory, ні про Fastify, логер і контекст запиту: логування операцій репозиторію (ADR 009) працює, бо порт викликає ті самі обгорнуті методи.

**Межа — правила тесту імпортів** (`tests/integration/layers.test.js`), з самоперевіркою, як для наявних правил:

- поза `server/modules/reports/` дозволено імпортувати лише `server/modules/reports/index.ts` (і `contract.ts` — лише `import type`);
- модуль імпортує лише власні файли, `server/core/` і нічого з `server/repositories/`, `server/db/`, `server/services/`, `server/routes/`, `server/context.js`, `fastify`, `bun:sqlite`;
- тест сканує `.js` **і `.ts`** — інакше файли модуля для нього невидимі.

**TypeScript** (варіант 1):

- `typescript` — `devDependency` з точною версією (ADR 004), лише для перевірки типів; виконує `.ts` Bun, збирає — `bun build`, як зараз;
- `tsconfig.json`: `strict`, `noEmit`, `allowImportingTsExtensions`, `moduleResolution: "bundler"`, `include` — лише `server/modules/**/*.ts`; JS-код поза модулем `tsc` не перевіряє;
- скрипт `typecheck` = `tsc -p tsconfig.json`; входить у `bun run ci` і в job `lint` CI (окремого job і зміни ruleset не потрібно, ADR 012);
- Biome лінтує й форматує `.ts` тими самими правилами.

**Тести:**

- наявні HTTP-тести звітів (in-memory і SQLite) проходять **без змін** — це доказ, що поведінка та сама;
- новий інтеграційний тест модуля з фальшивим портом (звичайний об'єкт з трьома методами, без сховища): `last30Days` і `monthly` повертають очікувані звіти; порт викликається рівно тими методами й межами дат, що в `specs/db.md` (R1 — 2 виклики в одному `withRead`, R2 — 1); `monthly` з невалідним місяцем кидає `ValidationError` до звернення до порту;
- рівень — інтеграційний (ADR 011: unit — лише `server/core/`); unit-рівень і мутації не змінюються.

## Consequences

### Позитивні

- Залежність модуля видно з типу: три методи замість усього сховища; підмінити її в тесті — звичайний об'єкт, без сховища й БД.
- Межу перевіряє тест імпортів, а контракт — `tsc` у CI: розійтися з кодом непомітно вони не можуть.
- Маршрути, `createApp`, контракт API, unit-тести й мутаційне тестування не змінюються.
- Без DI-контейнера й декораторів: збирання залежностей — один видимий рядок у `services/index.js`.

### Негативні / компроміси

- Нова `devDependency` (`typescript`) і другий інструмент перевірки поруч з Biome.
- Змішаний код: модуль на TS, решта на JS; JS-код, що викликає модуль, типів не перевіряє — контракт гарантований лише на межі всередині модуля й для його тесту.
- Чисті функції звітів лишаються в `core/`, тож «усе про звіти» не лежить в одній теці; це ціна того, що `core/` — спільна доменна логіка й об'єкт мутаційного тестування.
- Межа шарів ADR 007 і межа модуля тепер співіснують: модуль — це вертикальний зріз (сервіс + порт), а маршрути й репозиторії лишаються в своїх шарах.

### Подальші дії

- `server/modules/reports/contract.ts`, `index.ts`; зміни в `server/services/index.js`; видалити `server/services/reports.js`.
- `typescript`, `tsconfig.json`, скрипт `typecheck` у `ci` і в job `lint`.
- Правила в `tests/integration/layers.test.js` (і сканування `.ts`) з самоперевіркою; тест модуля з фальшивим портом.
- Уточнити ADR 007 рядком у шапці (модулі — вертикальні зрізи поверх шарів) і `standards/checklist.md` (`typecheck`).