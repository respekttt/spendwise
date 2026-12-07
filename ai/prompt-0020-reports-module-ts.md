# Промпт 0020: модуль звітів — межа, DI через порт, контракт на TypeScript

---

## Роль і джерела істини

Ти працюєш у репозиторії Expense Tracker, гілка `task5`. Вимірювання зроблено, звіт пишу я. Цей промпт — друга половина Завдання 5: винести модуль звітів за ADR 016. **Поведінка застосунку не змінюється.**

Пиши код **лише** за документами, у такому порядку пріоритету:

1. `standards/adr/016-reports-module-boundary-di.md` — увесь.
2. `specs/api-contract.md` («Звіт за 30 днів», «Місячний звіт»), `specs/db.md` (R1, R2 — запити й кількість викликів).
3. ADR 007 (шари, тест імпортів), 004 (точні версії), 009 (логування операцій репозиторію), 011 (рівні тестів, мутації), 012 (jobs CI, ruleset).
4. `standards/checklist.md`, `standards/definition-of-done.md`.

Якщо документи суперечать один одному або коду — зупинись і опиши розбіжність. Документи в `spec.md`, `specs/`, `standards/`, `ai/` не редагуй; помилки в них опиши у звіті.

Спершу прочитай повністю: `server/services/reports.js`, `server/services/index.js`, `server/routes/reports.js`, `server/core/reports.js`, `server/repositories/{memory,sqlite}/{expenses,categories,index}.js`, `server/repositories/logging.js`, `server/app.js`, `tests/integration/layers.test.js`, усі тести звітів, `package.json`, `biome.json`, `.github/workflows/ci.yml`, `stryker.config.json`.

Кожне твердження цього промпту й ADR 016 про код перевір сам (сигнатури методів репозиторіїв, синхронність, `this`, що сканує тест імпортів). Якщо код каже інше — зупинись і опиши.

## Обсяг

Кожен крок — окремим комітом у форматі Conventional Commits.

1. **Межа спершу — тест імпортів** (ADR 016, «Межа»):
   - `tests/integration/layers.test.js` сканує `.js` **і `.ts`**; перевір, що після цього наявні правила проходять без змін;
   - нові правила: поза `server/modules/reports/` — лише `server/modules/reports/index.ts` (і `contract.ts` лише через `import type`); модуль — лише власні файли і `server/core/`, нічого з `server/repositories/`, `server/db/`, `server/services/`, `server/routes/`, `server/context.js`, `fastify`, `bun:sqlite`;
   - самоперевірка, як для наявних правил: синтетичні порушення ловляться, дозволене — ні;
   - модуля ще немає — правила проходять на порожньому каталозі.
2. **TypeScript для перевірки типів** (ADR 016, «TypeScript»):
   - `typescript` у `devDependencies` з **точною** версією (останній стабільний реліз; яка — у звіт);
   - `tsconfig.json` точно за ADR: `strict`, `noEmit`, `allowImportingTsExtensions`, `moduleResolution: "bundler"`, `include` — лише `server/modules/**/*.ts`;
   - скрипт `typecheck`; `ci` = `check` + `typecheck` + `test:all` + `build`; у `.github/workflows/ci.yml` — крок `bun run typecheck` у job **`lint`** (нового job не додавати: назви jobs — контракт з ruleset, ADR 012);
   - Biome має форматувати й лінтувати `.ts` (перевір `files.includes`); якщо треба — лише розширити, правил не вимикати.
3. **Контракт** `server/modules/reports/contract.ts`:
   - лише типи й інтерфейси, без виконуваного коду: `IsoDate`, `CategoryTotalRow`, `LimitRow` (рядки порту — точно ті поля, що повертають репозиторії), `CategoryTotal`, `LimitState`, `Last30DaysReport`, `MonthlyReport` (поля — точно за контрактом API), `ReportsReadPort`, `ReportsDeps`, `ReportsModule`;
   - сигнатури порту — як у коді репозиторіїв і `withRead` (синхронні методи всередині асинхронного `withRead`), а не як в ADR, якщо вони різняться: тоді зупинись і опиши;
   - короткий коментар до кожного типу з посиланням на розділ контракту або `db.md`.
4. **Модуль і DI** (ADR 016, «Модуль», «DI»):
   - `server/modules/reports/index.ts`: `createReportsModule({ read }: ReportsDeps): ReportsModule` — логіка з `services/reports.js` без змін поведінки: ті самі виклики, ті самі межі дат, той самий `parseMonth` до звернення до порту, ті самі чисті функції з `server/core/reports.js`;
   - `server/services/index.js`: адаптер сховище → порт (з прив'язкою методів, якщо репозиторії на неї покладаються) і `reports: createReportsModule({ read: … })` під тим самим ключем;
   - видалити `server/services/reports.js`; маршрути, `createApp`, `server/core/` — без змін;
   - `bun run build` збирає `server/main.js` з модулем на TS.
5. **Тест модуля з фальшивим портом** (`tests/integration/`):
   - порт — звичайний об'єкт з трьома методами, що записує виклики; без сховища й БД;
   - `last30Days`: звіт за контрактом на відомих рядках; рівно один `withRead`, у ньому `totalsByCategory` і `limitsWithSpent` з межами `[today − 29, today]`;
   - `monthly`: один `withRead`, `totalsByCategory` з межами `YYYY-MM-01` … `YYYY-MM-31`; невалідний або майбутній місяць → `ValidationError` **до** будь-якого виклику порту;
   - файл тесту — `.js`: `include` `tsconfig.json` обмежено модулем (ADR 016), тож тест на `.ts` `tsc` однаково не перевіряв би.
6. **Документи коду:** README — рядок про `server/modules/` і `bun run typecheck`; більше нічого.

## Не робити

- Змін поведінки, маршрутів, контракту API, `server/core/`, репозиторіїв, міграцій.
- Переносу `server/core/reports.js` у модуль (ADR 016, варіант 1).
- DI-контейнера, декораторів, `reflect-metadata`.
- Переведення іншого коду на TS.
- Нових jobs CI, змін `stryker.config.json`.
- Змін в очікуваннях наявних тестів: якщо наявний тест звітів упав — це зміна поведінки, зупинись.
- Push.

## Пастки

1. **Тест імпортів не бачить `.ts`** — крок 1 перший саме тому: інакше модуль на TS обійшов би всі правила меж непомітно.
2. **`import type`.** Імпорт `contract.ts` поза модулем без `type` — порушення правила й зайвий код у збірці.
3. **`this` у репозиторіях.** Якщо методи репозиторію спираються на `this` або на обгортку логування (`repositories/logging.js`), адаптер має передавати обгорнуті методи, а не сирі — інакше зникнуть рядки `db operation` (ADR 009). Перевір тестом або логом, що рядки `db operation` для звітів є, як і раніше.
4. **Синхронність.** Методи репозиторіїв синхронні всередині `withRead`; тип порту не має робити їх `Promise`.
5. **Рівні тестів.** Тест модуля імпортує `server/modules/` — він інтеграційний (ADR 011).
6. **Windows.** Шляхи в тесті імпортів — через `node:path`, з нормалізацією `\` → `/`.

## Як працювати

- Після кожного кроку: `bun run ci` і `bun scripts/check-commits.js f49b6a0..HEAD`. Коміт з трейлером `Co-Authored-By`.
- Після кроку 4: `bun run mutation` — score той самий, що до промпту (модуль поза `mutate`, `core/` не змінено).
- Не пуш.

## Контрольна точка

Останній коміт — README (крок 6). Після нього нічого не комітиш.

## Звіт

1. Вивід останнього `bun run ci` (зокрема `typecheck`) з кодом виходу; вивід `check-commits.js`; підсумок `bun run mutation` до й після.
2. Коміти: хеш і повідомлення.
3. Версія TypeScript.
4. `contract.ts` повністю.
5. Як адаптер будує порт і як перевірено, що рядки `db operation` для звітів не зникли.
6. Кількість тестів по рівнях до й після; що жоден наявний тест не змінено (`git diff --stat` по `tests/`, крім `layers.test.js` і нового файлу).
7. Відхилення від документів і де вони мовчать.