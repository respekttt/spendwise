# Промпт 0020: список витрат — пакет `@spendwise/expense-list`, курсорна пагінація, DI через порт, контракт на TypeScript

---

## Роль і джерела істини

Ти працюєш у репозиторії Expense Tracker, гілка `task5`. Вимірювання зроблено (`docs/performance-report.md`), звіт веду я. Цей промпт — друга половина Завдання 5: винести список витрат в окрему бібліотеку за ADR 016 і запровадити пагінацію `GET /expenses` за новим контрактом. **Поведінка змінюється лише для `GET /expenses` і лише так, як описано в контракті API.** Решта маршрутів — без змін.

Пиши код **лише** за документами, у такому порядку пріоритету:

1. `standards/adr/016-expense-list-package-di.md` — увесь.
2. `specs/api-contract.md` — «Маршрути», «Загальні правила», «Вхідні поля» (`limit`, `before_date`, `before_id`), «Список витрат»; `specs/db.md` — E1, «Транзакції», «Тести, що випливають».
3. ADR 004 (точні версії), 007 (шари, межі, тест імпортів), 009 (логування операцій репозиторію), 011 (рівні тестів, мутації), 012 (jobs CI, ruleset), 013 (образ).
4. `standards/checklist.md`, `standards/definition-of-done.md`.

Якщо документи суперечать один одному або коду — зупинись і опиши розбіжність. Документи в `spec.md`, `specs/`, `standards/`, `ai/`, `docs/` не редагуй; помилки в них опиши у звіті.

Спершу прочитай повністю: `server/routes/expenses.js`, `server/routes/schemas.js`, `server/routes/reports.js` (`monthQuery` — зразок схеми query), `server/services/{index,expenses}.js`, `server/errors.js`, `server/core/{errors,validation}.js`, `server/repositories/{memory,sqlite}/{expenses,index}.js`, `server/repositories/logging.js`, `server/db/transaction.js`, `server/app.js`, `tests/integration/layers.test.js`, усі тести, що читають список (`GET /expenses`, `store.expenses.list()`, `EXPENSES.list`), `scripts/blue-green-check.js` і його тест, `perf/db-analysis.js` і його тест, `perf/load.js`, `package.json`, `bun.lock`, `biome.json`, `Dockerfile`, `.github/workflows/ci.yml`, `stryker.config.json`.

Кожне твердження цього промпту й ADR 016 про код перевір сам: сигнатури, синхронність методів репозиторіїв, що лежить у `store.expenses` (обгорнуті `withLog` функції), що сканує тест імпортів, як Fastify розбирає повторений query-параметр. Якщо код каже інше — зупинись і опиши.

## Обсяг

Кожен крок — окремий коміт у форматі Conventional Commits. Після кожного кроку `bun run ci` проходить.

1. **Межа спершу — тест імпортів** (ADR 016, «Межа — тест імпортів»):
   - `tests/integration/layers.test.js` сканує `.js` **і `.ts`** у `server/`, `packages/`, `tests/`, `scripts/`, `perf/`; наявні правила проходять без змін;
   - нові правила: поза `packages/expense-list/` — лише імпорт за назвою `@spendwise/expense-list`, без підшляхів і без відносних шляхів у `packages/`; бібліотека імпортує лише власні файли (нічого з `server/`, `fastify`, `bun:sqlite`, `pino`, `node:*`); `server/routes/` бібліотеку не імпортує; `server/errors.js` імпортує з неї лише `ListQueryError`;
   - самоперевірка, як для наявних правил: синтетичні порушення кожного правила ловляться, дозволене — ні;
   - бібліотеки ще немає — правила проходять на порожньому каталозі.
2. **Каркас бібліотеки й TypeScript** (ADR 016, «Бібліотека», «TypeScript і CI»):
   - `packages/expense-list/package.json` точно за ADR; кореневий `package.json`: `workspaces`, залежність `workspace:*`; `bun install` оновлює `bun.lock`;
   - `src/contract.ts` — **дослівно** інтерфейси з ADR 016 (коментарі можна доповнити посиланнями на розділи контракту);
   - `src/index.ts` поки лише реекспортує типи (`export type`) — повна реалізація в кроці 3;
   - `typescript` у `devDependencies` з **точною** версією (останній стабільний реліз; яка — у звіт); `tsconfig.json` за ADR; скрипт `typecheck`; `ci` = `check` + `typecheck` + `test:all` + `build`; у `.github/workflows/ci.yml` — крок `bun run typecheck` у job **`lint`** (нового job не додавати: назви jobs — контракт з ruleset, ADR 012);
   - `Dockerfile`: `packages/*/package.json` — в етап `deps` до `bun install`, `packages/` — у фінальний образ; перевір `docker build` і старт контейнера на порожній БД (`/ready`, `/version`), як це робить job `image`;
   - Biome форматує й лінтує `.ts`; правил не вимикати.
3. **Логіка бібліотеки** (ADR 016, «Поведінка», «Помилки»):
   - `parseListQuery(query): ListQuery` — правила `limit`, `before_date`, `before_id` з контракту API, «Вхідні поля», включно з неповною парою; `ListQueryError` з текстом, що називає поле; власна перевірка дати (не імпорт з `server/`);
   - `createExpenseList({ read }): ExpenseList` — `page(query)`: розбір, потім рівно один `read.withRead(() => read.listPage(cursor, limit))`;
   - тест бібліотеки з фальшивим портом (`tests/integration/expense-list.test.js`, імпорт лише за назвою пакета): кожен рядок «Вхідних полів» для трьох параметрів (валідні й невалідні значення з таблиці), `ListQueryError` **до** будь-якого виклику порту, рівно один `withRead` з одним `listPage`, `limit` за замовчуванням — 50, курсор передається як `{ spent_at, id }` з числовим `id`.
4. **Адаптери порту поруч зі старим методом** (ADR 016, «Адаптери й DI»):
   - `listPage(cursor, limit)` у `server/repositories/sqlite/expenses.js` (два запити з `specs/db.md`, E1, у `SQL`) і `server/repositories/memory/expenses.js` (той самий порядок і умова курсора); `RESULTS.expenses.listPage = rows`;
   - `list()` поки лишається — його ще викликає сервіс;
   - тест відповідності адаптерів (один набір проти обох сховищ): порядок; курсор усередині дати з кількома витратами; повний обхід сторінками з `limit` 1, 7, 50, 200 рівно по разу й у порядку повного списку на ≥ 1 000 витратах із кількома витратами на дату й `id`, не монотонними щодо `spent_at`; `[]` після останньої сторінки; виклик поза межею — помилка;
   - плани E1 у `tests/integration/sqlite-repos.test.js` за `specs/db.md`: перша сторінка — `SCAN expenses USING INDEX expenses_spent_at`, наступна — `SEARCH expenses USING INDEX expenses_spent_at`, обидві без `USE TEMP B-TREE`.
5. **Перемикання маршруту, DI і прибирання `list()`**:
   - `server/services/index.js`: порт зі сховища (`withRead` і обгорнутий `store.expenses.listPage`) і `expenseList: createExpenseList({ read: port })`; `list` із сервісу витрат прибрати;
   - маршрут `GET /expenses` зі схемою querystring (три необов'язкові поля `type: 'string'`, як `monthQuery`) викликає `services.expenseList.page(request.query)`;
   - `server/errors.js`: `[ListQueryError, 400]` у `DOMAIN_STATUS`;
   - прибрати `list()` з обох репозиторіїв і `RESULTS.expenses.list`;
   - HTTP-тести проти обох сховищ: перша сторінка, наступна за курсором, `limit` за замовчуванням і максимальний, `400` на кожен невалідний параметр, на неповну пару й на повторений параметр (тіло помилки — за «Загальними правилами»); рядок `db operation` з `method: 'listPage'` у лозі;
   - наявні тести, що читали весь список: якщо витрат у тесті ≤ 50 — очікування не змінюються; інакше — гортання або явний великий `limit` у виклику репозиторію. Тести, що робили знімок стану через `store.expenses.list()`, — `listPage(null, <більше за кількість витрат>)`.
6. **Клієнти списку** (ADR 016, «Клієнти списку»):
   - `scripts/blue-green-check.js` гортає `GET /expenses?limit=200&…` до сторінки, коротшої за ліміт; лишається лише з `node:*`; його тест перевіряє обхід кількох сторінок;
   - `perf/db-analysis.js`: E1 — два записи (перша сторінка з `limit` 50 і сторінка за курсором приблизно з середини списку) з планом, прочитаними рядками, часом і байтами; тест — за новими записами;
   - `perf/load.js` не змінюється (перевір, що він не залежить від довжини списку).
7. **Документи коду:** README — рядок про `packages/`, `bun run typecheck` і пагінацію `GET /expenses`; `perf/README.md` — що E1 в `db-analysis` тепер дві сторінки. Більше нічого.

## Не робити

- Змін інших маршрутів, контракту API, `server/core/`, міграцій, індексів (новий індекс не потрібен — `specs/db.md`, E1).
- `OFFSET`, загальної кількості витрат у відповіді, заголовків пагінації, зміни форми тіла.
- Імпортів з `server/` у бібліотеці; адаптерів SQLite чи in-memory в бібліотеці.
- DI-контейнера, декораторів, `reflect-metadata`.
- Переведення іншого коду на TS.
- Нових jobs CI, змін `stryker.config.json`.
- Зміни очікувань тестів, не пов'язаних зі списком: якщо такий тест упав — зупинись.
- Push.

## Пастки

1. **Тест імпортів не бачить `.ts`** — крок 1 перший саме тому.
2. **Приведення типів у query.** Fastify типово запускає Ajv з `coerceTypes: 'array'`: `type: 'integer'` перетворив би `"05"` на `5` і `"1.0"` на `1`, а контракт вимагає `400`. Тому в схемі лише `string`, правила — в `parseListQuery`. Повторений параметр приходить масивом — перевір, що схема дає `400`.
3. **`withLog` і `RESULTS`.** Метод без рядка в `RESULTS` валить створення сховища. Порт має отримати **обгорнутий** `listPage` зі `store.expenses`, а не сирий з `createExpensesRepo` — інакше зникнуть рядки `db operation` (ADR 009).
4. **Синхронність.** `listPage` синхронний усередині асинхронного `withRead`; тип порту не робить його `Promise`.
5. **Workspace в образі.** `bun install --frozen-lockfile --production` у етапі `deps` має бачити `packages/expense-list/package.json`, а фінальний образ — сам `packages/`, бо в `node_modules` лише посилання. Перевір збиранням образу, а не лише `bun run build`.
6. **`exports`.** Перевір, що Bun справді не дає імпортувати `@spendwise/expense-list/src/…`. Якщо дає — межу тримає лише тест імпортів, опиши це у звіті.
7. **`tsc` без вхідних файлів** падає з «No inputs were found» — тому `contract.ts` з'являється в тому самому кроці, що й `tsconfig.json`.
8. **Порівняння курсора в in-memory:** `spent_at < d || (spent_at === d && id < before_id)` — рядкове порівняння `YYYY-MM-DD` коректне; `id` з query — число після `parseListQuery`, а не рядок.
9. **Рівні тестів.** Тести бібліотеки й адаптерів — інтеграційні (ADR 011): unit-рівень лише для `server/core/`.
10. **Windows.** Шляхи в тесті імпортів — через `node:path`, з нормалізацією `\` → `/`.

## Як працювати

- Після кожного кроку: `bun run ci` і `bun scripts/check-commits.js f49b6a0..HEAD`. Коміт з трейлером `Co-Authored-By`.
- До кроку 1 і після кроку 5: `bun run mutation` — score той самий (`server/core/` не змінюється).
- Після кроку 2 і в кінці: `docker build` і старт контейнера на порожній БД.
- Не пуш.

## Контрольна точка

Останній коміт — документи коду (крок 7). Після нього нічого не комітиш.

## Звіт

1. Вивід останнього `bun run ci` (зокрема `typecheck`) з кодом виходу; вивід `check-commits.js`; `bun run mutation` до й після; результат `docker build` і перевірки контейнера.
2. Коміти: хеш і повідомлення.
3. Версія TypeScript.
4. `contract.ts` повністю і публічні експорти `index.ts`.
5. Як побудовано порт і як перевірено, що рядки `db operation` для списку є.
6. Плани E1 з тесту і вивід `perf/db-analysis.js` для E1 на M (рядки, час, байти обох сторінок) — порівняння з `perf/results/db-analysis/perf-M-42.db.json` (повний список: 10 000 рядків, 1 703 072 байти).
7. Кількість тестів по рівнях до й після; `git diff --stat tests/`; **кожна** змінена очікувана поведінка наявних тестів — файл, тест, було/стало, чому.
8. Чи тримає `exports` глибокі імпорти (пастка 6).
9. Відхилення від документів і де вони мовчать.
