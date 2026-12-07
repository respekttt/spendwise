# Spendwise — трекер витрат

**Захист:** [Завдання 1 — DEFENSE.md](DEFENSE.md) · [Завдання 2 — DEFENSE-task2.md](DEFENSE-task2.md) · [Завдання 3 — DEFENSE-task3.md](DEFENSE-task3.md)  · [Завдання 4 — DEFENSE-task4.md](DEFENSE-task4.md)

Вебінструмент для одного користувача: облік витрат за категоріями, ліміти на 30 днів і звіти. Вимоги — у [`spec.md`](spec.md), маршрути й формати — у [`specs/api-contract.md`](specs/api-contract.md), схема БД — міграції в [`server/db/migrations/`](server/db/migrations/) (ADR 014), стандарти й ADR — у [`standards/`](standards/). `GET /expenses` віддає список сторінками: `limit` (за замовчуванням 50, до 200) і курсор `before_date` + `before_id` останнього елемента попередньої сторінки (контракт, «Список витрат»).

Поточний стан: API витрат, категорій і звітів працює на SQLite (`bun:sqlite`); in-memory сховище лишається тестовим дублером, і ті самі HTTP-тести проходять на обох (ADR 007). UI ще не оновлено під API.

## Вимоги

- [Bun](https://bun.sh) **1.4.4** (точна версія — `package.json` → `packageManager`; мінімальна — `engines.bun`).
- [Node.js](https://nodejs.org) **22** (перевірено 22.20.0) — лише для `bun run mutation`: Stryker запускається в Node, тести однаково виконує `bun test` (ADR 011). Застосунку, тестам і CI Node не потрібен.
- Git — для `GET /version` і pre-commit hook.

## Встановлення

```bash
bun install
```

## Запуск

```bash
bun run start
# або без міграцій індексів і даних (так стартує контейнер, ADR 014)
bun server/main.js
```

`bun run start` = `bun server/db/migrate.js all && bun server/main.js`: спершу всі незастосовані міграції, потім сервер. Окремі кроки — `bun server/db/migrate.js schema|seed|index|data|all`, резервна копія — `bun server/db/migrate.js backup <шлях>` (`VACUUM INTO`, файла за шляхом не має існувати).

Сервер слухає `http://127.0.0.1:3000`. Перевірка: `curl http://127.0.0.1:3000/version`; готовність для деплою — `GET /ready` (`200 ready` або `503`).

### Змінні оточення

| Змінна | За замовчуванням | Призначення |
|---|---|---|
| `PORT` | `3000` | Порт HTTP-сервера. |
| `HOST` | `127.0.0.1` | Адреса, на якій слухає сервер. |
| `DB_PATH` | див. нижче | Шлях до файла SQLite. Явно заданий шлях використовується як є: його каталог має існувати, інакше процес завершується з кодом 1 і порт не відкривається (AC 12). |
| `GIT_SHA` | — | Значення для `GET /version`. Якщо не задано — `git rev-parse --short HEAD`, якщо й це недоступне — `unknown`. |

### Де лежить БД

Без `DB_PATH` робоча БД лежить поза робочою папкою (ADR 008), щоб її не синхронізував OneDrive і не зачепив git; каталог створюється під час старту:

- Windows: `%LOCALAPPDATA%\spendwise\spendwise.db`;
- Linux і macOS: `${XDG_DATA_HOME:-~/.local/share}/spendwise/spendwise.db`.

Шлях пишеться в лог рядком `database opened`. Інший файл, наприклад окрема БД для гілки:

```bash
DB_PATH=./task2.db bun run start          # bash
$env:DB_PATH = 'C:\data\task2.db'; bun run start   # PowerShell
```

На старті сервер відкриває файл, застосовує незастосовані міграції видів `schema` і `seed` з [`server/db/migrations/`](server/db/migrations/) (таблиці й «Інше»; номери застосованих — у таблиці `schema_migrations`), перевіряє `PRAGMA foreign_keys = 1` і що «Інше» одна. Будь-яка помилка — рядок `fatal` `database unavailable` і код виходу 1 до `listen()`. Демо-даних робоча БД не отримує. БД, створена раніше як `spendwise.db` у робочій папці, сама не підхопиться: вкажіть її в `DB_PATH`.

Якщо інший процес тримає файл БД (наприклад, `sqlite3` CLI з відкритою транзакцією), сервер повторює операцію до 5 разів і віддає `503` з `Retry-After: 1` (ADR 010).

## Перевірки

| Команда | Що робить |
|---|---|
| `bun run check` | Biome: форматування й лінтер для JS/JSON/CSS у всьому проєкті. |
| `bun run typecheck` | `tsc`: перевірка типів бібліотек `packages/` (TypeScript, ADR 016); решта коду — JS. |
| `bun run check:staged` | Те саме лише для файлів з індексу Git (використовується в hook). |
| `bun test` | Усі тести з `tests/`. |
| `bun run test:unit` | Unit-тести `tests/unit/`: чисті функції `server/core/`. |
| `bun run test:integration` | Інтеграційні тести `tests/integration/`: `createApp`, сховища, SQLite. |
| `bun run test:e2e` | E2E-тести `tests/e2e/`: окремий процес `bun server/main.js` через HTTP. |
| `bun run test:all` (`make test`) | Unit, потім інтеграційні, потім E2E; зупиняється на першому рівні, що впав. |
| `bun run mutation` (`make mutation`) | Мутаційне тестування `server/core/` (StrykerJS, unit-тести на кожному мутанті); звіти — у `reports/mutation/`, поза git. **Потрібен Node 22** — лише для цієї команди. |
| `bun run smoke` | Лише smoke-тест (`tests/integration/smoke.test.js`). |
| `bun run build` | Збірка `server/main.js` у `dist/` — перевірка, що імпорти розв'язуються. |
| `bun run ci` | Повна перевірка: Biome, `typecheck`, `test:all`, збірка. |

Рівні тестів і правила мутацій — [`specs/testing.md`](specs/testing.md), [ADR 011](standards/adr/011-testing-levels-and-mutation.md); результати мутацій — [`docs/mutation-report.md`](docs/mutation-report.md). `make` у Windows за замовчуванням немає — там ті самі команди через `bun run`.

Автоматичне виправлення форматування: `bun x biome check --write .`

## Pre-commit hook

Hook лежить у `.githooks/pre-commit` і запускає Biome (staged), smoke-тест, усі тести та збірку. Увімкнути його один раз після клонування:

```bash
git config core.hooksPath .githooks
```

Той самий каталог дає hook `.githooks/commit-msg`: він перевіряє повідомлення коміту на Conventional Commits тим самим скриптом, що й CI (`bun scripts/check-commits.js`, ADR 012).

Не обходьте hook через `git commit --no-verify` без задокументованої причини.

## CI

Workflow — [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (GitHub Actions, ADR 012). Запускається на `pull_request` у `main` і `push` у `main`, права на рівні workflow — лише `contents: read`. Кожна перевірка — окремий job; назви jobs стоять у ruleset `main`, тож змінюються лише разом з ним:

| Job | Що робить |
|---|---|
| `lint` | `bun run check`; `bun run typecheck`; `shellcheck deploy/*.sh` (агент деплою) |
| `test-unit` | `bun run test:unit` |
| `test-integration` | `bun run test:integration` |
| `test-e2e` | `bun run test:e2e` |
| `build` | `bun run build` |
| `image` | `docker build --build-arg GIT_SHA=<короткий SHA>`, контейнер без томів: `GET /ready` → `200` до 30 с, `GET /version` = SHA; контейнер видаляється навіть після провалу |
| `commits` | лише PR: `bun scripts/check-commits.js <base>..<head>` (Conventional Commits) |
| `publish` | лише `push` у `main` після всіх jobs, крім `commits`: образ у `ghcr.io/respekttt/spendwise` з тегами `<повний SHA>` і `main`; єдиний job з `packages: write` |

Bun ставиться через `oven-sh/setup-bun` з версією з `package.json` (`packageManager`), залежності — `bun install --frozen-lockfile`. `GIT_SHA` — `git rev-parse --short HEAD`; у PR це SHA тестового merge-коміту GitHub.

Локальний еквівалент перевірок коду — `bun run ci`. Образ локально: `docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t spendwise .`, запуск — `docker run --rm -p 127.0.0.1:3000:3000 spendwise`.

### Кінці рядків

`.gitattributes` задає `* text=auto eol=lf`: у робочій копії всі текстові файли мають LF навіть на Windows з `core.autocrlf=true`. Інакше Biome (очікує LF) падає на чистому checkout у Windows, хоча в CI на Linux проходить. Якщо у старому клоні файли досі з CRLF, оновіть їх після pull: `git rm --cached -r -q . && git reset --hard` (втратите незакомічені зміни — спершу закомітьте їх).

## Staging

- **HTTPS:** <https://74-152-54-45.sslip.io>
- **HTTP:** <http://74.152.54.45> (запасний шлях, якщо сертифікат не видадуть)

Кожен коміт у `main` після зеленого CI стає версією staging: `publish` кладе образ у GHCR, агент на VM раз на 60 с тягне тег `main` і розгортає його blue-green (ADR 013). Яка версія зараз — `curl https://74-152-54-45.sslip.io/version` (короткий SHA коміту `main`). Встановлення й відкат — [`deploy/README.md`](deploy/README.md), перевірка сценаріїв — [`docs/staging-check.md`](docs/staging-check.md).

## Структура

```text
.github/workflows/ci.yml  CI (GitHub Actions), окремі jobs
Dockerfile                образ застосунку (ADR 013)
scripts/check-commits.js  перевірка Conventional Commits (CI і hook commit-msg)
.githooks/                pre-commit і commit-msg hooks
server/
  main.js          точка входу: env, версія, відкриття й перевірка БД → createSqliteStore → createApp → listen
  app.js           фабрика createApp({ store, now, version, logger }); БД не відкриває
  errors.js        формат помилок: доменні помилки → HTTP-коди, setErrorHandler/setNotFoundHandler
  routes/          HTTP: схеми форми запиту, today, виклик сервісу
  services/        сценарії й межі транзакцій (withTransaction / withRead)
  core/            чисті правила: гроші, час, назви, валідація, звіти, доменні помилки
  repositories/
    logging.js     withLog і мапа RESULTS: рядок `db operation` для кожного методу (ADR 009)
    sqlite/        SQL за specs/db.md, переклад кодів SQLite у доменні помилки
    memory/        in-memory дублер з тими самими методами (тести)
  db/index.js      openDb(path, { busyTimeoutMs, kinds }), openCheckedDb — перевірка старту (ADR 008, 014)
  db/transaction.js  BEGIN IMMEDIATE / DEFERRED, захист від async-функцій, ретраї на SQLITE_BUSY (ADR 010)
  db/migrate.js    runner міграцій і CLI (ADR 014)
  db/migrations/   NNNN-<вид>-<назва>.sql: schema, seed, index, data
packages/expense-list/  бібліотека @spendwise/expense-list (TS): сторінка GET /expenses через порт { withRead, listPage } (ADR 016)
public/            статичний UI
tests/             тести Bun: unit/, integration/, e2e/, helpers/ (ADR 011)
```

### Помилки API

Тіло будь-якої помилки — `{ "error": "<текст українською>" }` (контракт, «Загальні правила»). Маршрут, якому треба повернути `400` з описом поля або `404`, кидає `HttpError` з [`server/errors.js`](server/errors.js):

```js
import { HttpError } from '../errors.js';

throw new HttpError(400, 'amount: сума має бути більшою за 0');
throw new HttpError(404, 'Витрату не знайдено');
```

Текст `HttpError` віддається клієнту як є, тому він має бути публічним. Будь-яка інша помилка без коду `4xx` стає `500` «Внутрішня помилка сервера», а подробиці потрапляють лише в лог.
