# Промпт 0014: CI окремими jobs, перевірка комітів, Docker-образ, версійовані міграції, `GET /ready`

---

## Роль і джерела істини

Ти працюєш у репозиторії Expense Tracker, гілка `task4`. Завдання 3 злито в `main` (`065d72a`). Завдання 4 — CI/CD. Цей промпт — перша з двох частин:

- **0014 (цей):** CI окремими jobs, `scripts/check-commits.js`, `Dockerfile`, runner міграцій, `GET /ready`, публікація образу в GHCR.
- **0015 (наступний):** агент на VM, Caddy, деплой blue-green, сценарії на staging.

Пиши код **лише** за документами, у такому порядку пріоритету:

1. `specs/ci-cd.md`, увесь: розд. 2 (jobs, Conventional Commits), 5 (міграції), 6.1 (`/ready`), сценарії 1, 2, 7, 8, критерії 1, 2, 4, 5, 7, 9.
2. `standards/adr/012-ci-jobs-commits-main-protection.md`, `014-versioned-migrations.md` — повністю; `013-cd-blue-green-single-vm.md` — лише «Образ» і «Реєстр» у «Decision».
3. `specs/api-contract.md` (`GET /ready`, `GET /version`), `specs/testing.md` (рівні тестів, правила `mkdtemp`).
4. ADR 004 (точні версії), 005, 007 (шари), 008 (старт БД), 010 (`busy_timeout`, ретраї), 011 (рівні тестів).
5. `standards/checklist.md`, `standards/definition-of-done.md`.

Якщо документи суперечать один одному або чогось бракує, зупинись і спитай, не вигадуй. Спершу прочитай ці файли повністю, а також `server/db/`, `server/main.js`, `server/app.js`, `server/routes/`, `tests/helpers/`, `tests/integration/layers.test.js`, `.github/workflows/ci.yml`, `.githooks/`, `package.json`, `.gitattributes`, README. Документи в `spec.md`, `specs/`, `standards/`, `ai/` не редагуй; помилки в них опиши у звіті.

Кожне твердження цього промпту про стан коду перевір сам. Якщо код каже інше, зупинись і опиши розбіжність.

## Обсяг

### Робити

Кроки по черзі, **кожен окремим комітом** у форматі Conventional Commits (з кроку 1 він перевіряється).

1. **`scripts/check-commits.js` і hook** (ADR 012, «Коміти»):
   - режими: діапазон `<base>..<head>` і файл повідомлення (для hook);
   - регулярний вираз, виняток `^Revert ".+"$`, `--no-merges`, відхилення `fixup!`/`squash!`, вивід хеша й першого рядка, код `1` — точно за ADR;
   - `.githooks/commit-msg` викликає скрипт; README — один рядок поруч з наявним `core.hooksPath`;
   - інтеграційний тест у `tests/integration/`: тимчасовий git-репозиторій у `mkdtemp` з комітами валідного й невалідного формату, трейлерами, merge-комітом (`Merge branch 'main' into …`), комітом з `git revert`, `fixup!`; каталог видаляється, тест перевіряє, що його немає;
   - прогони скрипт по `065d72a..HEAD`: усі коміти `task4` мають пройти. Якщо ні — зупинись і покажи, які.
2. **Runner міграцій** (ADR 014, «Decision»):
   - `server/db/migrate.js`; `server/db/migrations/0001-schema-initial.sql`, `0002-seed-default-category.sql`, `0003-index-initial.sql` — SQL з нинішнього `schema.sql` без змін у самих інструкціях, розкладений за таблицею ADR; `schema.sql` видалити;
   - таблиця `schema_migrations`, контрольна сума SHA-256 після CRLF → LF, правила невідомих номерів, порядок для `index`/`data`, транзакція на міграцію — точно за ADR;
   - `openCheckedDb` на старті: `schema` і `seed` з `busy_timeout = 5000`, потім `0`, потім `verifyDb`;
   - CLI: `bun server/db/migrate.js schema|seed|index|data|all|backup <шлях>`;
   - тести (`openDb` у тестах) застосовують усі чотири види — схема тестів така сама, як робоча;
   - `package.json`: `start` → `bun server/db/migrate.js all && bun server/main.js`;
   - інтеграційні тести — **усі** пункти «Подальших дій» ADR 014, зокрема порівняння структури через `PRAGMA` (не тексту з `sqlite_master`) і умову `WHERE` частинного індексу. БД зі старого `schema.sql` для тесту — фікстура з **текстом** `schema.sql` на `065d72a` у `tests/fixtures/`, не з історії git під час тесту.
3. **`GET /ready`** (контракт, spec 6.1, ADR 014): `200`/`503` за контрактом; `503` після `SIGTERM` до закриття сервера; доступ до БД — за шарами ADR 007 (який шар питає версію схеми — вибери за ADR і опиши у звіті); тест імпортів шарів лишається зеленим. Тести: `200`; `503`, коли версія схеми нижча за очікувану; `200`, коли вища; `503` під час завершення.
4. **`Dockerfile` і `.dockerignore`** (ADR 013, «Образ»): багатоетапний, `oven/bun` з точною версією з `packageManager`; лише production-залежності, `server/`, `public/`; не root; каталог `/data` належить користувачу процесу; `ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/data/spendwise.db`; `ARG GIT_SHA` → `ENV GIT_SHA`; `LABEL org.opencontainers.image.source=https://github.com/respekttt/spendwise`; **`CMD ["bun", "server/main.js"]`**, не `bun run start`. Перевір локально, якщо є Docker: збірка, старт без томів, `/ready` → `200`, `/version` → переданий SHA; у звіт — розмір образу й `docker run --rm <образ> id`.
5. **CI** (ADR 012, «Розбивка»): `.github/workflows/ci.yml` з jobs `lint`, `test-unit`, `test-integration`, `test-e2e`, `build`, `image`, `commits`, `publish`:
   - тригери: `pull_request` у `main` і `push` у `main`;
   - `permissions: contents: read` на рівні workflow; `packages: write` лише в `publish`;
   - `commits` — лише на `pull_request`, checkout з `fetch-depth: 0`;
   - `image` — `docker build --build-arg GIT_SHA=<короткий SHA>`, контейнер без томів, опитування `/ready` до 30 с, потім `/version` дорівнює SHA; контейнер зупиняється навіть після провалу;
   - `publish` — лише `push` у `main`, `needs: [lint, test-unit, test-integration, test-e2e, build, image]` — **без `commits`**: на `push` він пропущений, і `publish` з такою залежністю не запустився б ніколи (ADR 012); `docker login ghcr.io` з `GITHUB_TOKEN`, теги `ghcr.io/respekttt/spendwise:<повний SHA>` і `:main`;
   - нових сторонніх actions не додавай; `continue-on-error` заборонено;
   - `shellcheck` **поки не додавай**: скриптів у `deploy/` ще немає, його додає 0015.

### Не робити

- Агент, `deploy/`, Caddy, systemd — це 0015.
- Ruleset на GitHub, видимість пакета GHCR — це мої ручні кроки.
- Змін у бізнес-логіці, маршрутах, крім `/ready`, у контракті відповідей.
- Нових залежностей у `package.json`.
- Ослаблення наявних тестів, `skip`, вимкнення правил Biome.
- Push.

## Пастки

1. **SQL міграцій 0001–0003 — той самий, що в `schema.sql`.** Змінити зміст означає змінити схему наявних БД. Перенесення з іншими пробілами чи коментарями дозволено: тест порівнює структуру.
2. **`IF NOT EXISTS` скрізь у 0001–0003:** на БД зі старого `schema.sql` вони мають лише записатися в `schema_migrations`.
3. **`busy_timeout = 5000` лише до `listen()`.** Після старту — `0`, як у ADR 010; тест ADR 010 на `503` має лишитися зеленим.
4. **CRLF.** Тест контрольної суми: той самий файл з CRLF дає ту саму суму.
5. **`schema_migrations` у `:memory:`.** Кожне нове з'єднання — порожня БД; міграції застосовуються в межах `openDb`.
6. **`GIT_SHA` у CI.** Короткий SHA для `--build-arg` і `/version`, повний — для тегу образу. У PR SHA — тестового merge-коміту GitHub.
7. **Назви jobs — контракт з ruleset** (ADR 012). Пиши їх точно як у списку.
8. **Тести рівнів.** Нові тести `migrate.js` і `check-commits.js` — інтеграційні: вони працюють з файлами, процесами й git. У `tests/unit/` — лише чисті функції `server/core/`.
9. **Windows.** Розробка на Windows: шляхи через `node:path`, `rmSync` з повторами (`d748c51`), git у тесті — з явними `user.name`/`user.email` у тимчасовому репозиторії.

## Як працювати

- Після кожного кроку: `bun run ci` і `bun scripts/check-commits.js 065d72a..HEAD`. Коміт з трейлером `Co-Authored-By`.
- Не пуш.

## Контрольна точка

Останній коміт — CI (крок 5). Після нього нічого не комітиш.

## Звіт

1. Повний вивід останнього `bun run ci` (тести по рівнях) з кодом виходу; вивід `check-commits.js 065d72a..HEAD`.
2. Коміти: хеш і повідомлення.
3. Вибір шару для `/ready` і чому він відповідає ADR 007.
4. Docker: локальна перевірка (або причина, чому не вдалося), розмір образу, вивід `id`.
5. `specs/ci-cd.md` — критерії 1, 2, 4, 5, 7, 9 пункт за пунктом: виконано / ні / залежить від ручних кроків.
6. Відхилення від документів і де вони мовчать.
7. Що мені зробити вручну перед 0015: ruleset (точні назви статусів), публічний пакет після першого `publish`.