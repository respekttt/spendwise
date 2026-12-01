# Шаблон архітектурного рішення — MADR (`adr-template.md`)

# ADR NNN: <коротка назва рішення>

- **Status:** Proposed
- **Date:** YYYY-MM-DD
- **Related spec:** <шлях до spec або розділ>
- **Supersedes:** <ADR NNN — лише якщо це рішення замінює попереднє>

## Context

<Яка проблема або суперечність виникла?>
<Які обмеження проєкту й факти потрібно врахувати?>

## Decision Drivers

- <Критерій 1: точність/безпека/простота/продуктивність/вартість>
- <Критерій 2>
- <Критерій 3>

## Considered Options

1. **<Варіант А>:** <переваги та недоліки>.
2. **<Варіант Б>:** <переваги та недоліки>.
3. **<Варіант В, якщо є>:** <переваги та недоліки>.

## Decision

<Обрано варіант ... . Що конкретно робимо, де саме і за яких умов?>
<Посилання на правила, формат даних, API чи тест, якщо потрібно.>

## Consequences

### Позитивні
- <Яку вигоду отримуємо?>

### Негативні / компроміси
- <Які ризики та обмеження приймаємо?>

### Подальші дії
- <Що потрібно реалізувати або перевірити?>

## Правила застосування

- **Status:** `Proposed` — обговорюється; `Accepted` — затверджено; `Deprecated` — більше не застосовується; `Superseded by ADR NNN` — замінено новим рішенням.
- Заміна рішення оформлюється з двох боків: у новому ADR заповнюється поле `Supersedes: ADR NNN`, а старому ставиться статус `Superseded by ADR <новий номер>`. Так зв'язок видно з обох документів.
- В одному ADR фіксуйте **одну** значущу розвилку, а не кілька незалежних рішень.
- У `Decision` описуйте конкретний вибір; у `Context` — проблему, а не заздалегідь написане виправдання вибору.
- Не видаляйте прийняті ADR заднім числом: нове рішення оформлюйте новим ADR і позначайте старе як замінене.
- Після прийняття ADR відповідні `spec`, код і тести мають відповідати рішенню.

## ADR проєкту

- [ADR 001 — представлення грошових сум](adr/001-money-representation.md). Пояснює, зокрема, межу `1.005`: `Math.round(1.005 * 100) / 100` дає `1`, а не `1.01`.
- [ADR 002 — нормалізація назв категорій](adr/002-category-name-normalization.md).
- [ADR 003 — визначення `today` за `Europe/Kyiv` та інжектований годинник](adr/003-kyiv-today-and-clock.md).
- [ADR 004 — рантайм, HTTP і SQLite: Bun + Fastify + `bun:sqlite`](adr/004-runtime-http-sqlite.md), зокрема порівняння з `better-sqlite3`.
- [ADR 005 — інструменти перевірки: Biome, pre-commit hook і CI](adr/005-checks-biome-hook-ci.md).
- [ADR 006 — поділ відповідальності `routes → core → db`](adr/006-layers-routes-core-db.md).
- [ADR 007 — шари `routes → services → core / repositories`, межу транзакції оголошує сервіс](adr/007-layers-routes-services-repositories.md).
- [ADR 008 — доступ до SQLite: одне з'єднання `bun:sqlite`, перевірка на старті](adr/008-sqlite-connection-and-startup.md); уточнює ADR 004.
- [ADR 009 — контекст запиту через `AsyncLocalStorage` і `mixin()` pino](adr/009-request-context-als.md).
- [ADR 010 — поведінка на збоях: `Idempotency-Key` для `POST` і ретраї на `SQLITE_BUSY`](adr/010-idempotency-and-busy-retries.md).
- [ADR 011 — рівні тестів, одна команда й мутаційне тестування StrykerJS](adr/011-testing-levels-and-mutation.md).
- [ADR 012 — CI окремими jobs, перевірка Conventional Commits, ruleset для `main`](adr/012-ci-jobs-commits-main-protection.md).
- [ADR 013 — CD: образ у GHCR, агент на VM, Caddy, blue-green на одній машині](adr/013-cd-blue-green-single-vm.md).
- [ADR 014 — версійовані міграції SQLite; уточнює ADR 008](adr/014-versioned-migrations.md).