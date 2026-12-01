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

## 4. Ще не перевірено

Ці перевірки робляться тестовим PR з окремої гілки після мерджу PR #5, коли в `main` уже буде новий CI. PR закривається без мерджу; у цей розділ додаються посилання на прогони.

| Що (spec) | Як | Очікувано |
|---|---|---|
| Формат (сценарій 1) | невідформатований файл у `server/` | `lint` червоний, решта зелені |
| Лінт (сценарій 1) | невикористана змінна | `lint` червоний, решта зелені |
| Тест (сценарій 1) | зламане очікування в unit-тесті | `test-unit` червоний, решта зелені |
| Імпорт (сценарій 1) | зламаний шлях імпорту в `server/` | `build` червоний, з ним тести, що імпортують модуль |
| Формат коміту (сценарій 2) | коміт `оновив звіт` | `commits` червоний, у лозі — хеш і перший рядок |
| `publish` (критерій 3) | прогони вище | `publish` у PR не запускається; на `push` у `main` — лише після зелених перевірок |

У кожному випадку — скриншот недоступної кнопки мерджа.

## Що знайдено

- Ruleset збігається зі spec і ADR 012 за всіма десятьма вимогами (розд. 1).
- Порожній bypass діє і на власника: обидва push відхилено (розд. 2, 3).
- `--force` з гілки-нащадка не перевіряє заборону force-push, бо історію він не переписує. Ця заборона доведена конфігурацією, а не прогоном (розд. 3).