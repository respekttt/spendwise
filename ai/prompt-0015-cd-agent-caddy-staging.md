# Промпт 0015: агент деплою, Caddy, systemd, перевірка blue-green

---

## Роль і джерела істини

Ти працюєш у репозиторії Expense Tracker, гілка `task4-cd` від `main` (`ce48aa6`, злито PR #5). У `main` уже є: CI окремими jobs, ruleset, образ `ghcr.io/respekttt/spendwise` (публічний, теги `<повний SHA>` і `main`), міграції з CLI `server/db/migrate.js`, `GET /ready`. Цей промпт — друга частина Завдання 4: усе, що працює на VM.

**Ти не маєш доступу до VM** і не намагаєшся його отримати. Ти пишеш файли в `deploy/`, інструкцію встановлення й інструмент перевірки; встановлюю й перевіряю на машині я.

Пиши код **лише** за документами, у такому порядку пріоритету:

1. `standards/adr/013-cd-blue-green-single-vm.md` — увесь: «Розкладка на VM», «Агент» (кроки 1–9, перший запуск, невдача), «HTTPS», наслідки.
2. `specs/ci-cd.md`: розд. 4 (машина, межі доступу), 6 (`/ready`, цикл деплою), сценарії 4–9, критерії 6, 10–14.
3. `standards/adr/014-versioned-migrations.md` («Де що виконується», `backup`), `012-…` (`lint`), `010` (`503` і ретраї).
4. `specs/api-contract.md` (`GET /ready`, `GET /version`, `POST /expenses`, `Idempotency-Key`).
5. `standards/checklist.md`, `standards/definition-of-done.md`.

Якщо документи суперечать один одному або чогось бракує, зупинись і спитай, не вигадуй. Спершу прочитай ці файли повністю, а також `Dockerfile`, `.github/workflows/ci.yml`, `server/main.js`, `server/app.js`, `server/routes/ready.js`, `server/db/migrate.js`, `tests/integration/ready.test.js`, README. Документи в `spec.md`, `specs/`, `standards/`, `ai/` не редагуй, помилки в них опиши у звіті.

Кожне твердження цього промпту про стан коду перевір сам. Якщо код каже інше, зупинись і опиши розбіжність.

## Обсяг

### Робити

Кроки по черзі, **кожен окремим комітом** у форматі Conventional Commits.

1. **`return503OnClosing: false`** у `Fastify({…})` (`server/app.js`). Причина: після `SIGTERM` `main.js` ставить `shuttingDown` і викликає `app.close()`; з типовим `true` Fastify сам відповідає `503` своїм тілом на запити, що прийшли після `close()`, і `GET /ready` віддає не тіло з контракту (`{ "error": … }`), а тіло Fastify. Тест: після початку закриття `GET /ready` повертає `503` з тілом **за контрактом**. Як надійно потрапити в стан «закриття почалося, з'єднання ще живе» — вибери сам (наприклад, справжній порт і keep-alive-з'єднання, відкрите до `close()`); якщо надійного способу без таймерів-вгадувань немає — зупинись і опиши.
2. **`deploy/Caddyfile`** (ADR 013, «HTTPS», «Розкладка»): два сайти — `74-152-54-45.sslip.io` (автоматичний HTTPS) і `http://74.152.54.45` (без перенаправлення); обидва `import /etc/caddy/upstream.caddy`. **`deploy/upstream.initial.caddy`** — `respond "starting" 503` для встановлення (ADR 013, «Перший запуск»).
3. **`deploy/agent.sh`** — цикл ADR 013 точно за кроками 1–9, перший запуск і невдача:
   - `#!/usr/bin/env bash`, `set -euo pipefail`; один запуск за раз — `flock` на файлі в `/srv/spendwise/`;
   - налаштування — змінні на початку з типовими значеннями (`ROOT=/srv/spendwise`, `IMAGE=ghcr.io/respekttt/spendwise:main`, `NETWORK=spendwise`), щоб скрипт можна було запустити на будь-якій Linux-машині з Docker;
   - кольори запускаються **з образу за digest** (`…@sha256:…`), не за тегом: тег `main` рухається;
   - `docker run` кольорів — **без `-p`/`--publish`**, з `--network`, `--restart unless-stopped`, `-v $ROOT/data:/data`;
   - `/ready` — `docker exec <колір> bun -e` з `fetch('http://127.0.0.1:3000/ready')`, код `0` лише для `200`; таймаут 60 с;
   - резервна копія — `docker exec <активний> bun server/db/migrate.js backup /data/backups/<UTC-час>-<короткий SHA>.db`, лишаються 5 останніх;
   - індекси — `docker exec <новий> bun server/db/migrate.js index` після `/ready`, до перемикання; дані — `… data` після перемикання і на кожному запуску без нового digest;
   - перемикання — запис `$ROOT/caddy/etc/upstream.caddy` через тимчасовий файл у тому самому каталозі і `mv`, потім `docker exec caddy caddy reload --config /etc/caddy/Caddyfile`; якщо `reload` упав — повернути попередній `upstream.caddy` і завершити з кодом `1`;
   - стан — `$ROOT/state` (`ACTIVE=…`, `DIGEST=…`, `PREVIOUS_DIGEST=…`), запис через тимчасовий файл і `mv`;
   - старий колір — пауза 10 с, `docker stop -t 30`; не видаляти (ADR 013, крок 7);
   - очищення образів — крок 9: лишити активний і попередній digest;
   - кожен крок пише в stdout один рядок з часом, кроком і кольором (journald збирає stdout).
4. **systemd:** `deploy/spendwise-agent.service` (`Type=oneshot`, `ExecStart=/opt/spendwise/agent.sh`, `User=` — користувач з групи `docker`, не root; ім'я — змінна в `deploy/README.md`) і `deploy/spendwise-agent.timer` (`OnBootSec=30s`, `OnUnitActiveSec=60s`).
5. **`shellcheck deploy/*.sh`** окремим кроком у job `lint` (ADR 012). Перевір у лозі CI, що `shellcheck` у runner-і є; якщо немає — `apt-get install` у тому самому job. Інших змін у CI немає.
6. **`deploy/README.md`** — інструкція встановлення для Ubuntu 24.04, від порожньої машини до першого деплою, кожна команда окремо:
   - каталоги `/srv/spendwise/{data,data/backups,caddy/data,caddy/config,caddy/etc}`; власник `/srv/spendwise` і `caddy/etc/` — користувач агента (крок 4), власник `data/` — UID:GID з `docker run --rm <образ> id` (агент 0014 бачив `1000`; команда однаково в інструкції). Обидва власники записуються явно, навіть якщо UID збігаються;
   - мережа `spendwise`; `Caddyfile` і `upstream.initial.caddy` (як `upstream.caddy`) — у `/srv/spendwise/caddy/etc/`; контейнер `caddy` (офіційний образ, **точна** версія, яку ти перевірив на Docker Hub), `-p 80:80 -p 443:443`, томи `caddy/data:/data`, `caddy/config:/config` і **каталог** `caddy/etc:/etc/caddy`, `--restart unless-stopped`;
   - перевірка анонімного pull: `docker logout ghcr.io; docker pull ghcr.io/respekttt/spendwise:main`;
   - `agent.sh` → `/opt/spendwise/`, unit-файли, `systemctl enable --now spendwise-agent.timer`, `journalctl -u spendwise-agent -f`;
   - як оновити `deploy/` на машині (вручну, ADR 013), як відкотитися на попередній digest;
   - нагадування: `ufw` не захищає опубліковані порти контейнерів (ADR 013), тож `-p` — лише в `caddy`.
7. **`scripts/blue-green-check.js`** — інструмент сценарію 5, запускається з моєї машини (Windows, Bun): `bun scripts/blue-green-check.js --url <адреса> --seconds <N>`:
   - `GET /version` кожні 200 мс; рахує коди, записує кожну зміну тіла з часом;
   - паралельно `POST /expenses` раз на секунду з унікальним `Idempotency-Key` у категорію «Інше» (id бере з `GET /categories`), `description` з позначкою прогону; `503` повторює з тим самим ключем після `Retry-After`;
   - наприкінці: кількість відповідей за кодами, послідовність SHA, чи змінився SHA рівно один раз і не повернувся; перевірка через `GET /expenses`, що кожна витрата прогону є рівно один раз; код виходу `0` лише коли все за сценарієм 5;
   - імпортує лише `node:*` і `bun:*`, не `server/`; інтеграційний тест проти `createApp` на справжньому порту (короткий прогін без деплою: SHA не змінюється, усі `GET` — `200`, усі `POST` — рівно по одному).
8. **`docs/staging-check.md`** — заготовка для сценаріїв 4–9 і критеріїв 10–14: для кожного — команда (на VM чи з моєї машини), що записати, порожнє місце під вивід. Сценарій 5 — через `blue-green-check.js` і `docker stats --no-stream` у циклі на VM; критерій 13 — перевірка портів 22, 80, 443, 3000 з Windows (`Test-NetConnection`); сценарій 6 — як отримати образ, у якому структурна міграція падає, **не** зливаючи його в `main` (наприклад, локально зібраний образ, переданий агенту через змінну `IMAGE`).

### Не робити

- Доступ до VM, SSH, ключі, адреси адмін-інтерфейсів — ні в CI, ні в скриптах репозиторію (spec, межі доступу).
- Змін у CI, крім `shellcheck`; у `Dockerfile`; у міграціях; у ruleset.
- `-p`/`--publish` для кольорів у будь-якому файлі.
- Docker Compose, Watchtower, Traefik, сторонніх агентів (ADR 013 їх відкинув).
- Нових залежностей у `package.json`.
- Push.

## Пастки

1. **Digest, не тег.** Порівнюй і запускай за `RepoDigests`; інакше після `docker pull` старий колір при рестарті підхопить новий образ.
2. **Перший запуск** не має старого кольору, резервної копії й `PREVIOUS_DIGEST`; усі кроки, що їх чіпають, мають це враховувати.
3. **`set -e` і `docker exec`.** Опитування `/ready` очікує ненульові коди, поки колір стартує; цикл не має обриватися на першому.
4. **Невдача не чіпає трафік.** На кроках 3–5 — жодних змін `upstream.caddy` і `state`; новий колір зупиняється й видаляється.
5. **`caddy reload` атомарний,** але файл `upstream.caddy` — ні: пиши через `mv`.
6. **Монтуй каталог, не файл.** `mv` створює новий inode; файл, змонтований в контейнер окремо (`-v …/upstream.caddy:/etc/caddy/upstream.caddy`), прив'язаний до старого inode, тож `caddy reload` прочитав би старий upstream, трафік не перемкнувся б, а агент вважав би, що все вдалося. Тому `caddy/etc:/etc/caddy` цілим каталогом (ADR 013, «Розкладка»). Після `reload` агент перевіряє `docker exec caddy cat /etc/caddy/upstream.caddy`: там має бути новий колір, інакше відкат і код `1`.
7. **Час.** Ім'я резервної копії й рядки логу — UTC, без пробілів у назві файла.
8. **Windows.** `blue-green-check.js` має працювати в PowerShell; `deploy/*.sh` і unit-файли — з кінцями рядків LF (перевір `.gitattributes`).
9. **Тестові дані.** `blue-green-check.js` пише в БД staging; позначка в `description` дозволяє їх знайти.

## Як працювати

- Після кожного кроку: `bun run ci`; для кроків 3–4 ще `shellcheck deploy/*.sh`, якщо доступний. Коміт з трейлером `Co-Authored-By`.
- Якщо локально є Linux з Docker — прожени `agent.sh` з тимчасовим `ROOT` і локально зібраним образом: перший запуск, деплой нового образу, невдалий деплой. Якщо ні — опиши, що не перевірено.
- Не пуш.

## Контрольна точка

Останній коміт — `docs/staging-check.md` (крок 8). Після нього нічого не комітиш.

## Звіт

1. Повний вивід останнього `bun run ci` з кодом виходу; вивід `shellcheck`.
2. Коміти: хеш і повідомлення.
3. Як тест кроку 1 потрапляє в стан закриття і чому він не залежить від таймінгу.
4. Що з `agent.sh` перевірено запуском, а що — лише читанням.
5. `specs/ci-cd.md` — сценарії 4–9 і критерії 6, 10–14: що готово з боку репозиторію, що лишається мені на VM.
6. Відхилення від документів і де вони мовчать.
7. Мої ручні кроки на VM по черзі, з посиланнями на розділи `deploy/README.md`.