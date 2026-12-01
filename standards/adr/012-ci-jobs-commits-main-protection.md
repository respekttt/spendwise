# ADR 012: CI окремими jobs, перевірка Conventional Commits власним скриптом і ruleset для `main`

- **Status:** Proposed
- **Date:** 2026-12-01
- **Related spec:** `specs/ci-cd.md`, розд. 2, 3; ВП-1, ВП-2; критерії 1–5
- **Related ADR:** 004, 005, 011, 013

## Context

Зараз CI — один job, що викликає `bun run ci` (ADR 005): Biome, `test:all`, збірка. Якщо він червоний, з PR не видно, що саме впало, а правила захисту гілки можуть вимагати лише цей один статус. `specs/ci-cd.md` вимагає окремі перевірки з постійними назвами, перевірку формату комітів, публікацію образу лише після всіх перевірок і захист `main` від прямого й force-push.

Обмеження й факти:

- **Залежності.** ADR 004 тримає мінімум залежностей; у проєкті три runtime- і дві dev-залежності. Bun — єдиний обов'язковий рантайм; Node потрібен лише для мутацій (ADR 011).
- **Історія комітів.** Повідомлення в репозиторії вже здебільшого у форматі `type(scope): опис`, українською, з трейлерами `Co-Authored-By` і `Claude-Session`; мердж — merge commit (`Merge pull request #N …`). Spec не перевіряє стару історію.
- **Захист гілки.** Rulesets доступні в публічних репозиторіях на GitHub Free; їх бачить кожен з доступом на читання; список обходу (bypass) можна лишити порожнім; ruleset можна імпортувати з JSON ([GitHub Docs, «Creating rulesets for a repository»](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository); [«Available rules for rulesets»](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)).
- **Обов'язкові статуси** в правилах захисту вказуються за назвою job, тож назва — частина контракту між workflow і ruleset.

Три розвилки тут в одному ADR, бо назви jobs потрібні ruleset-у, а job `commits` — це і є вибір інструмента.

## Decision Drivers

- **Видимість:** у PR одразу видно, яка перевірка червона.
- **Мінімум залежностей і рантаймів** (ADR 004, ADR 011).
- **Однакова перевірка локально й у CI** (ADR 005: hook і CI роблять те саме).
- **Перевірюваність налаштувань:** захист `main` має бути видно й можна відтворити, а не лише «натиснуто в UI».

## Considered Options

### Розбивка CI

1. **Один job, кроки всередині.** Як зараз; у PR — один статус.
2. **Окремі jobs, кожен викликає один скрипт `package.json`.** Кожен job ставить Bun і залежності (кілька секунд), але має свій статус і назву.
3. **Матриця за рівнями тестів.** Компактний YAML, але назви статусів генеруються з матриці, і їх легко зламати, перейменувавши елемент.

### Перевірка комітів (ВП-1)

1. **commitlint** (`@commitlint/cli` + `@commitlint/config-conventional`). Стандарт де-факто, гнучкі правила. Дві нові dev-залежності з транзитивними; працює під Node, як Stryker, а локальний hook тоді теж потребує Node.
2. **Стороння GitHub Action з commitlint.** Без змін у `package.json`, але працює лише в CI; локальний hook довелося б робити окремо, і правила могли б розійтися.
3. **Власний скрипт на Bun.** Один регулярний вираз для першого рядка, `git log --no-merges` для діапазону. Без залежностей, той самий файл у CI і в hook `commit-msg`. Правила — лише ті, що в spec; усе складніше доведеться дописувати самому.

### Захист `main` (ВП-2)

1. **Класична branch protection.** Знайома, але налаштування видно лише адміністраторам, і їх не можна імпортувати з файла.
2. **Ruleset.** Видимий усім з доступом на читання (рев'юер може перевірити сам), порожній bypass-список забороняє обхід і власнику, правила можна зберегти як JSON і відтворити імпортом.

## Decision

**Розбивка.** `.github/workflows/ci.yml` з jobs `lint`, `test-unit`, `test-integration`, `test-e2e`, `build`, `image`, `commits`, `publish` (варіант 2). Назви jobs — постійні, саме вони стоять в ruleset.

- `lint` → `bun run check`; `test-*` → `bun run test:unit|test:integration|test:e2e`; `build` → `bun run build`. Скрипти не змінюються; `bun run ci` лишається локальною командою (ADR 005).
- `image` → `docker build` з `--build-arg GIT_SHA`, потім контейнер на порожній БД у тимчасовому каталозі: `GET /ready` → `200`, `GET /version` → той самий SHA. Збірка образу описана в ADR 013.
- `publish` → лише на `push` у `main`, `needs` від усіх інших jobs; публікує образ (ADR 013). Лише в ньому `permissions: packages: write`; на рівні workflow — `contents: read`.
- `continue-on-error` заборонено. Сторонні actions, крім `actions/checkout` і `oven-sh/setup-bun` (вже є), не додаються: Docker і `git` на `ubuntu-latest` є.

**Коміти** (варіант 3). `scripts/check-commits.js`:

- вхід — діапазон `<base>..<head>` (у CI — `github.event.pull_request.base.sha`..`head.sha`, checkout з `fetch-depth: 0`) або файл повідомлення (hook `commit-msg`);
- перевіряє лише перший рядок: `^(feat|fix|docs|test|refactor|perf|build|ci|chore|style|revert)(\([^()\s]+\))?!?: \S`; решта повідомлення, зокрема трейлери, не перевіряється;
- merge-коміти пропускає (`--no-merges`); `fixup!`/`squash!` відхиляє;
- на помилку друкує хеш і перший рядок кожного невідповідного коміту, код виходу `1`.

Job `commits` запускається лише на `pull_request`: у `main` коміти потрапляють тільки через PR. Назва PR не перевіряється: при мерджі через merge commit вона потрапляє лише в тіло merge-коміту, а перший рядок — `Merge pull request #N …`, який правило пропускає. Локально — hook `.githooks/commit-msg` з тим самим скриптом.

**Захист `main`** (варіант 2). Ruleset `main` на гілку за замовчуванням:

- зміни лише через PR, без обов'язкових схвалень (автор один, spec розд. 3);
- обов'язкові статуси: `lint`, `test-unit`, `test-integration`, `test-e2e`, `build`, `image`, `commits`; гілка має бути актуальною щодо `main`;
- заборонено force-push і видалення;
- bypass-список порожній;
- дозволений спосіб мерджа — merge commit.

Знімок ruleset — `docs/ruleset-main.json`, отриманий через `gh api repos/respekttt/spendwise/rulesets/<id>`; ним же ruleset відтворюється імпортом.

## Consequences

### Позитивні

- У PR видно сім окремих статусів; червоний показує, що зламалось, без читання логу.
- Жодної нової залежності; той самий скрипт перевіряє коміт локально й у CI.
- `publish` фізично не може стартувати, поки хоч одна перевірка червона (`needs`).
- Налаштування захисту видно рев'юеру й відтворювані з файла.

### Негативні / компроміси

- Кожен job окремо ставить Bun і залежності: CI триває довше за суму команд, хоча кожна перевірка й далі секунди.
- Власний скрипт перевіряє лише формат першого рядка; правила commitlint на кшталт довжини рядка чи регістру опису не перевіряються.
- Перейменування job без зміни ruleset зробить PR назавжди «чекаючим» статусу; назви змінюються лише разом з ruleset і `docs/ruleset-main.json`.
- Порожній bypass блокує й власника: якщо CI зламається не з вини коду (збій GitHub Actions), мердж чекатиме або вимагатиме тимчасово змінити ruleset, що видно в його історії.
- `image` і `publish` збирають образ двічі (у PR і після мерджу); образ з PR не публікується.

### Подальші дії

- `scripts/check-commits.js` з інтеграційним тестом: тимчасовий git-репозиторій з комітами різних форматів, merge-комітом і трейлерами (spec, критерій 2).
- `.githooks/commit-msg`; рядок у `standards/checklist.md`.
- Перебудувати `ci.yml`; створити ruleset і зберегти знімок; відтворити сценарії 1–3 spec з посиланнями на червоні прогони.
- Оновити ADR 005: CI тепер окремими jobs; локальний `bun run ci` без змін.