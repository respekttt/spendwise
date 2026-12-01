# Аудит CI і захисту `main` — Завдання 4

- **Навіщо:** живі докази, що CI і правила `main` справді блокують порушення, а не лише описані (`specs/ci-cd.md`, сценарії 1–3, критерії 1–3; ADR 012).
- **Середовище:** Windows, PowerShell 7, Git; репозиторій `respekttt/spendwise`.
- **Правила `main`:** ruleset, знімок — [`docs/ruleset-main.json`](ruleset-main.json).

Кожен розділ: що зроблено, команда або посилання на прогін, вивід, результат.

## 1. Прямий `push` у `main` (сценарій 3)

- **Дата:** 2026-12-01
- **Команда:**

```
git push origin HEAD:main
```

- **Вивід:**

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

- **Результат:** GitHub відхилив push правилом ruleset «Changes must be made through a pull request» (`GH013`). `main` не змінився.

## 2. `force-push` у `main` (сценарій 3)

- **Дата:** —
- **Команда:** `git push --force origin HEAD:main`
- **Вивід:** _ще не виконано_
- **Очікувано:** відхилено (`GH013`), з правилом про заборону force-push і PR.

## 3. PR з порушеннями (сценарій 1)

Окремий тестовий PR (або по коміту на випадок у ньому), після прогону — закрити без мерджу.

| Випадок | Що змінено | Очікувано | Прогін | Результат |
|---|---|---|---|---|
| Формат | невідформатований файл у `server/` | `lint` червоний | — | _ще не виконано_ |
| Лінт | невикористана змінна | `lint` червоний | — | _ще не виконано_ |
| Тест | зламане очікування в unit-тесті | `test-unit` червоний | — | _ще не виконано_ |
| Імпорт | зламаний шлях імпорту в `server/` | `build` червоний, з ним тести, що імпортують модуль | — | _ще не виконано_ |

У кожному випадку кнопка мерджа недоступна (скриншот), а решта jobs статусу не змінює, крім випадку «Імпорт».

## 4. Коміт не за Conventional Commits (сценарій 2)

- **Коміт:** `оновив звіт`
- **Очікувано:** `commits` червоний, у лозі — хеш і перший рядок коміту.
- **Прогін:** _ще не виконано_

## 5. `publish` не стартує на червоному коміті (критерій 3)

- **Що перевірити:** у прогонах розділу 3 job `publish` відсутній (PR), а на `push` у `main` він запускається лише після зелених `lint`, `test-*`, `build`, `image`.
- **Прогін:** _ще не виконано_

## Що знайдено

- _заповнюється за результатами розділів 2–5_