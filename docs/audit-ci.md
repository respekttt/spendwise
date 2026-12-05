# Аудит CI і захисту `main` — Завдання 4

- **Дата:** 2026-12-01
- **Навіщо:** довести, що правила `main` і CI справді блокують порушення, а не лише описані (`specs/ci-cd.md`, розд. 3, сценарії 1–3, критерії 1–3; ADR 012).
- **Середовище:** Windows, PowerShell 7, Git; репозиторій `respekttt/spendwise`, гілка `task4`, [PR #5](https://github.com/respekttt/spendwise/pull/5).
- **Правила `main`:** ruleset `main` (id `28514982`), створено 2026-12-01 23:21; знімок — [`docs/ruleset-main.json`](ruleset-main.json), отримано `gh api repos/respekttt/spendwise/rulesets/28514982`.

## 1. Конфігурація: ruleset проти spec і ADR 012

Кожну вимогу звірено з полем у знімку ruleset.

| Вимога (spec, розд. 3; ADR 012) | Правило в `ruleset-main.json` | Збігається |
|---|---|---|
| Діє на `main` | `conditions.ref_name.include: ["~DEFAULT_BRANCH"]`, `enforcement: "active"` | так |
| Зміни лише через PR | `pull_request` | так |
| Схвалення рев'юера не вимагається | `required_approving_review_count: 0` | так |
| Спосіб мерджа — merge commit | `allowed_merge_methods: ["merge"]` | так |
| Обов'язкові статуси: `lint`, `test-unit`, `test-integration`, `test-e2e`, `build`, `image`, `commits` | `required_status_checks` — ті самі сім `context` | так |
| Статуси лише від GitHub Actions | `integration_id: 15368` у кожного статусу (застосунок GitHub Actions) | так |
| Гілка актуальна щодо `main` | `strict_required_status_checks_policy: true` | так |
| Force-push заборонено | `non_fast_forward` | так |
| Видалення `main` заборонено | `deletion` | так |
| Обходу немає, зокрема для власника | `bypass_actors: []`, `current_user_can_bypass: "never"` | так |

`publish` серед обов'язкових статусів немає навмисно: він запускається лише на `push` у `main`, тож на PR його ніколи не буде, і PR чекав би його вічно (ADR 012).

## 2. Прямий `push` у `main` (сценарій 3)

```
git push origin HEAD:main
```

```
Total 0 (delta 0), reused 0 (delta 0), pack-reused 0 (from 0)
remote: error: GH013: Repository rule violations found for refs/heads/main.
remote: Review all repository rules at https://github.com/respekttt/spendwise/rules?ref=refs%2Fheads%2Fmain
remote:
remote: - Changes must be made through a pull request.
remote:
To https://github.com/respekttt/spendwise
 ! [remote rejected] HEAD -> main (push declined due to repository rule violations)
error: failed to push some refs to 'https://github.com/respekttt/spendwise'
```

![Відхилений push у main](img/audit-ci-push-main.png)

**Результат:** відхилено правилом `pull_request` (`GH013`). `main` не змінився. Push робив власник репозиторію: порожній bypass діє і на нього.

## 3. `push --force` у `main` (сценарій 3)

```
git push --force origin HEAD:main
```

```
Enumerating objects: 6, done.
Counting objects: 100% (6/6), done.
Delta compression using up to 18 threads
Compressing objects: 100% (4/4), done.
Writing objects: 100% (4/4), 1.92 KiB | 1.92 MiB/s, done.
Total 4 (delta 2), reused 0 (delta 0), pack-reused 0 (from 0)
remote: Resolving deltas: 100% (2/2), completed with 2 local objects.
remote: error: GH013: Repository rule violations found for refs/heads/main.
remote: Review all repository rules at https://github.com/respekttt/spendwise/rules?ref=refs%2Fheads%2Fmain
remote:
remote: - Changes must be made through a pull request.
remote:
remote: - 7 of 7 required status checks are expected.
remote:
To https://github.com/respekttt/spendwise
 ! [remote rejected] HEAD -> main (push declined due to repository rule violations)
error: failed to push some refs to 'https://github.com/respekttt/spendwise'
```

**Результат:** відхилено двома правилами: `pull_request` і `required_status_checks` (у коміта немає жодного з семи статусів).

**Чого цей прогін не доводить.** `task4` — нащадок `main`, тож для GitHub цей push — перемотування вперед без переписування історії, і `--force` нічого не змінює. Тому спрацювали правила про PR і статуси, а не `non_fast_forward`: воно діє лише на push, що переписує історію `main` (наприклад, `git push --force origin main~1:main`).

**Заборону переписування історії** перевірено за конфігурацією (розд. 1, правило `non_fast_forward`). Push, що переписує `main`, навмисно не робили: якби правило з якоїсь причини не спрацювало, історія `main` справді переписалася б, а DoD це забороняє.

## 4. Тестові PR (сценарії 1, 2, критерій 3)

Тестові PR з окремих гілок від `main` (`5c331ca`), 2026-12-05. Коміти — з `--no-verify`: CI має ловити те, що пройшло повз локальні хуки. Правки в PowerShell (`Set-Content` пише CRLF) у репозиторій потрапили з LF завдяки `.gitattributes` (`* text=auto eol=lf`): `git ls-files --eol` — `i/lf`, diff кожного PR — один рядок. PR закриваються без мерджу.

Плановані перевірки:

| Що (spec) | Як | Очікувано |
|---|---|---|
| Формат (сценарій 1) | невідформатований файл у `server/` | `lint` червоний, решта зелені |
| Лінт (сценарій 1) | невикористана змінна | `lint` червоний, решта зелені |
| Тест (сценарій 1) | зламане очікування в unit-тесті | `test-unit` червоний, решта зелені |
| Імпорт (сценарій 1) | зламаний шлях імпорту в `server/` | `build` червоний, з ним тести, що імпортують модуль |
| Формат коміту (сценарій 2) | коміт `оновив звіт` | `commits` червоний, у лозі — хеш і перший рядок |
| `publish` (критерій 3) | прогони вище | `publish` у PR не запускається; на `push` у `main` — лише після зелених перевірок |

У кожному випадку — стан мерджу (`mergeStateStatus` з `gh pr view`) і скрін перевірок PR.

Результат:

| PR | Зміна | Червоні job | `publish` | Мердж | Прогін |
|---|---|---|---|---|---|
| [#12](https://github.com/respekttt/spendwise/pull/12) формат | `MAX_MONEY   =   ` у `server/core/money.js` | `lint` (`Formatter would have printed…`) | `skipping` | `BLOCKED` | [47526050096](https://github.com/respekttt/spendwise/actions/runs/47526050096) |
| [#8](https://github.com/respekttt/spendwise/pull/8) лінт, до фіксу | `const auditUnused = 1;` у `server/core/money.js` | **жодного**: `noUnusedVariables` — лише попередження (`!`), `biome check .` виходить з 0 | `skipping` | **`CLEAN`** | [47525981455](https://github.com/respekttt/spendwise/actions/runs/47525981455) |
| [#8](https://github.com/respekttt/spendwise/pull/8) лінт, після фіксу ([PR #13](https://github.com/respekttt/spendwise/pull/13)) | те саме + `main` з фіксом (Update branch) | `lint` (`biome check --error-on-warnings .`) | `skipping` | `BLOCKED` | [47526417278](https://github.com/respekttt/spendwise/actions/runs/47526417278) |
| [#9](https://github.com/respekttt/spendwise/pull/9) тест | `toBe(0.31)` у `tests/unit/core.test.js` | `test-unit` (`Expected: 0.31, Received: 0.3`) | `skipping` | `BLOCKED` | [47525990818](https://github.com/respekttt/spendwise/actions/runs/47525990818) |
| [#10](https://github.com/respekttt/spendwise/pull/10) імпорт | `'./mony.js'` у `server/core/reports.js` | `build` (`Could not resolve: "./mony.js"`), `test-unit`, `test-integration`, `test-e2e`, `image` | `skipping` | `BLOCKED` | [47525998138](https://github.com/respekttt/spendwise/actions/runs/47525998138) |
| [#11](https://github.com/respekttt/spendwise/pull/11) формат коміту | порожній коміт `оновив звіт` | `commits` (у лозі `ee96f93b346f52794301a086fb5c12a5648e25c8 оновив звіт`) | `skipping` | `BLOCKED` | [47526006431](https://github.com/respekttt/spendwise/actions/runs/47526006431) |

- **Імпорт:** `test-unit` червоний, бо `reports.test.js` імпортує зламаний модуль; `image` — бо контейнер не стартує. Це відповідає spec: «тести, що імпортують зламаний модуль або запускають сервер».
- **`publish` (критерій 3):** у всіх PR — `skipping`. На `push` у `main` після мерджу PR #13 ([47526399236](https://github.com/respekttt/spendwise/actions/runs/47526399236)) `publish` запустився після зелених `lint`, `test-*`, `build`, `image`.
- `mergeStateStatus` — з `gh pr view <n> --json mergeStateStatus` до мерджу PR #13 (після нього всі, крім #8, — `BEHIND`).
- Скріни — вкладка Checks кожного PR (знято без входу на GitHub, тому кнопки мерджа на них немає; стан мерджу — `mergeStateStatus` вище).

Лінт до фіксу — усі job зелені, PR можна злити:

![PR #8 до фіксу: усі перевірки зелені](img/audit-ci-pr8-lint-before.png)

Лінт після фіксу (Update branch з `main`, де вже PR #13) — `lint` червоний:

![PR #8 після фіксу: lint червоний](img/audit-ci-pr8-lint-after.png)

![PR #12 формат: lint червоний](img/audit-ci-pr12-format.png)

![PR #9 тест: test-unit червоний](img/audit-ci-pr9-test.png)

![PR #10 імпорт: build, test-*, image червоні](img/audit-ci-pr10-import.png)

![PR #11 формат коміту: commits червоний](img/audit-ci-pr11-commit.png)

## Що знайдено

- Ruleset збігається зі spec і ADR 012 за всіма десятьма вимогами (розд. 1).
- Порожній bypass діє і на власника: обидва push відхилено (розд. 2, 3).
- `--force` з гілки-нащадка не перевіряє заборону force-push, бо історію він не переписує. Ця заборона доведена конфігурацією, а не прогоном (розд. 3).
- **Лінт не блокував мердж** (розд. 4): з `preset: recommended` у Biome 2 невикористана змінна — попередження, `biome check` виходить з 0, `lint` зелений, PR #8 був `CLEAN`. Виправлено в [PR #13](https://github.com/respekttt/spendwise/pull/13): скрипт `check` — `biome check --error-on-warnings .`; після нього той самий PR — `lint` червоний, `BLOCKED`.