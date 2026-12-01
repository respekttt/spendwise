# ADR 013: CD — образ у GHCR, агент на VM за pull-моделлю, Caddy і blue-green на одній машині

- **Status:** Proposed
- **Date:** 2026-12-01
- **Related spec:** `specs/ci-cd.md`, розд. 4, 6; ВП-4…ВП-7; критерії 4–6, 10–14
- **Related ADR:** 008, 010, 012, 014

## Context

`specs/ci-cd.md` вимагає: кожен коміт у `main` після зеленого CI стає версією staging; трафік іде лише на версію, що пройшла `GET /ready`; CI не має доступу ні до машини, ні до БД; безперервний `GET /version` під час деплою не бачить жодної помилки.

Обмеження й факти:

- **SQLite — файл на диску однієї машини** (ADR 008). PaaS з постійним диском дають деплой із зупинкою: Render прямо пише, що диск вимикає zero-downtime deploys ([Render, «Persistent Disks»](https://render.com/docs/disks)); у Fly.io bluegreen-стратегія не працювала з volumes ([форум Fly, 2023](https://community.fly.io/t/bluegreen-deploys-and-volumes/14433)). Тому — власна VM.
- **Машина** (spec, розд. 4): `74.152.54.45`, Ubuntu 24.04.5 LTS, Docker 29.10.1, 887 МіБ RAM + 2 ГіБ swap, `ufw` відкриває 22, 80, 443.
- **Docker обходить `ufw`:** трафік на опубліковані порти контейнерів перенаправляється в таблиці `nat` раніше, ніж до нього доходять правила `ufw` ([Docker Docs, «Packet filtering and firewalls»](https://docs.docker.com/engine/network/packet-filtering-firewalls/)).
- **Два процеси на одному файлі** — уже розв'язаний випадок: `busy_timeout = 0`, ретраї, `503` з `Retry-After` (ADR 010), перевірено з другим процесом під `BEGIN IMMEDIATE`.
- **GHCR:** новий пакет приватний, публічний пакет тягнеться без автентифікації; пакет, пов'язаний з репозиторієм до першої публікації, успадковує його доступ для workflows ([GitHub Docs, «Configuring a package's access control and visibility»](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)).
- **Traefik** з Docker-провайдером знімає з маршрутизації контейнери без статусу `healthy`, і це навмисна поведінка ([traefik/traefik #7732](https://github.com/traefik/traefik/issues/7732)). Отже, коли обидва кольори здорові, Traefik ділить трафік між ними.
- **Caddy:** зміна конфігурації через admin API чи `caddy reload` — без простою; якщо нова конфігурація хибна, стара повертається без простою ([Caddy, «API»](https://caddyserver.com/docs/api)). Caddy сам отримує сертифікати Let's Encrypt.
- **Let's Encrypt:** до 50 сертифікатів на зареєстрований домен за 7 днів, домен визначається за Public Suffix List ([Let's Encrypt, «Rate Limits»](https://letsencrypt.org/docs/rate-limits/)). Чи є `sslip.io` у Public Suffix List, я не перевірив; якщо ні, ліміт ділять усі користувачі `sslip.io`.

Чотири розвилки в одному ADR, бо вони залежать одна від одної: від проксі залежить, як агент перемикає трафік; від реєстру — чи потрібні агенту облікові дані; HTTPS залежить від проксі.

## Decision Drivers

- **Сценарій 5 spec:** SHA змінюється рівно один раз, без змішаного трафіку на дві версії.
- **Найменше привілеїв:** CI не знає про машину, машина не тримає секретів GitHub.
- **Мало рухомих частин** на машині з 887 МіБ RAM.
- **Відтворюваність:** усе, що на машині, лежить у репозиторії.

## Considered Options

### Реєстр (ВП-4)

1. **GHCR, публічний пакет.** Публікує `GITHUB_TOKEN` з `packages: write`, VM тягне без автентифікації. Репозиторій і так публічний, секретів в образі немає.
2. **GHCR, приватний пакет.** На VM потрібен токен з `read:packages`, тобто секрет GitHub на машині.
3. **Docker Hub.** Окремий акаунт і токен у секретах репозиторію; ліміти анонімних pull.

### Проксі (ВП-5)

1. **Traefik з healthcheck.** Перемикання «саме», але під час перекриття здорові обидва кольори, і трафік ділиться між версіями: сценарій 5 не виконується. Docker-провайдеру потрібен доступ до Docker API, тобто привілеї, рівні root на машині.
2. **Caddy, upstream задає агент.** Агент пише в файл, на який колір іти, і робить `caddy reload`. Перемикання явне й атомарне; автоматичний HTTPS; доступу до Docker API не потрібно.
3. **nginx.** Явне перемикання через `nginx -s reload` теж працює, але HTTPS — окремо через certbot і cron.

### Агент (ВП-6)

1. **systemd-таймер + shell-скрипт з репозиторію.** Кожен крок циклу видно в коді й у `journalctl`; стан — у файлі.
2. **Watchtower або подібне.** Оновлює контейнер, зупиняючи старий і запускаючи новий на його місці; blue-green, readiness і міграції індексів він не робить.
3. **Webhook від CI на машину.** Порушує межу доступу spec: CI мусить знати адресу й секрет машини.

### HTTPS (ВП-7)

1. **Caddy + `74-152-54-45.sslip.io`.** Справжній сертифікат без власного домену; ризик ліміту Let's Encrypt, якщо `sslip.io` не в Public Suffix List.
2. **HTTP за IP.** Нічого не налаштовувати; трафік не шифрується.
3. **Обидва:** HTTPS на імені `sslip.io`, HTTP на IP як запасний шлях.

## Decision

**Реєстр:** GHCR, публічний пакет `ghcr.io/respekttt/spendwise`, пов'язаний з репозиторієм (`LABEL org.opencontainers.image.source`). `publish` (ADR 012) публікує теги `<повний SHA>` і `main`. VM тягне образи без облікових даних.

**Образ:** багатоетапний `Dockerfile` на офіційному образі `oven/bun` з версією з `packageManager`; лише `bun install --production`, `server/`, `public/`; без `tests/`, `.git`, файлів БД. `ARG GIT_SHA` → `ENV GIT_SHA`. Процес — не root; `HOST=0.0.0.0`, `PORT=3000`, `DB_PATH=/data/spendwise.db`.

**Розкладка на VM** (`/srv/spendwise/`, усі файли — з `deploy/` у репозиторії):

| Що | Як |
|---|---|
| Мережа | одна user-defined bridge `spendwise` |
| `spendwise-blue`, `spendwise-green` | без опублікованих портів; bind mount `/srv/spendwise/data:/data` (локальний диск); `--restart unless-stopped` |
| `caddy` | офіційний образ з точною версією; **єдиний** контейнер з `-p 80:80 -p 443:443`; `--restart unless-stopped`; admin API лише всередині контейнера |
| Перемикач | `/srv/spendwise/upstream.caddy` — один рядок `reverse_proxy spendwise-<колір>:3000`, підключений у `Caddyfile` через `import` |
| Стан агента | `/srv/spendwise/state`: активний колір і digest його образу |

**Агент** (варіант 1): `deploy/agent.sh`, systemd `spendwise-agent.service` (oneshot) і `.timer` (`OnBootSec=30s`, `OnUnitActiveSec=60s`); один запуск за раз (`flock`). На кожен запуск:

1. `docker pull ghcr.io/respekttt/spendwise:main`; digest той самий, що в `state` → лише незастосовані міграції даних (ADR 014) і вихід.
2. Резервна копія: `VACUUM INTO` через активний контейнер у `/srv/spendwise/data/backups/`, лишаються 5 останніх.
3. Неактивний колір перестворюється з новим образом і стартує; структура й seed застосовуються на старті (ADR 014).
4. Чекати `GET /ready` → `200` до 60 с (`docker exec` у новий контейнер, бо його порт назовні закритий).
5. Міграції індексів у новому контейнері (ADR 014).
6. Перезаписати `upstream.caddy`, `caddy reload`; записати `state`.
7. Почекати 10 с, поки старий колір доробить запити, `docker stop -t 30` старого: `SIGTERM` → `/ready` = `503`, `app.close()`. Зупинений вручну контейнер з `unless-stopped` після перезавантаження машини не стартує.
8. Міграції даних (ADR 014).

Невдача на кроках 3–5 → новий колір зупиняється, `upstream.caddy` і `state` не змінюються, причина — у `journalctl -u spendwise-agent`, вихід з кодом `1`. Наступна спроба — коли з'явиться інший digest.

**HTTPS** (варіант 3): у `Caddyfile` два сайти — `74-152-54-45.sslip.io` з автоматичним HTTPS і `http://74.152.54.45` без перенаправлення. Обидва ведуть на той самий `import`. Якщо сертифікат не видадуть, staging лишається доступним по HTTP.

**Пам'ять:** без лімітів контейнерів, поки AC 12 не покаже перевищення; якщо покаже — `--memory` для кольорів у цьому ADR.

## Consequences

### Позитивні

- Справжній blue-green із SQLite: трафік перемикається один раз, явно, лише на готовий колір.
- У CI немає ні адреси, ні ключів машини; на машині немає секретів GitHub.
- Відкат — той самий цикл з попереднім SHA-тегом; образ і резервна копія БД лежать на машині.
- Конкуренція двох процесів за файл покрита ADR 010, а не новим кодом.

### Негативні / компроміси

- **Агент — власний код,** і його помилка може покласти staging. Перевіряється лише сценаріями на staging і `shellcheck`, unit-тестів у нього немає.
- **Одна машина — одна точка відмови.** Blue-green захищає від поганого релізу, а не від падіння VM.
- **Docker обходить `ufw`:** будь-який `-p`, доданий кольору «для налагодження», відкриє порт в інтернет. Правило «порти публікує лише `caddy`» перевіряє AC 13.
- **Затримка до 60 с + час pull** після `publish`; про результат деплою CI не знає, лише `/version` і `journalctl`.
- **Зміни в `deploy/`** (агент, `Caddyfile`, unit-файли) потрапляють на машину вручну, власником по SSH; агент сам себе не оновлює.
- **HTTPS не гарантовано:** ліміт Let's Encrypt для `sslip.io` не перевірено.
- **Під час міграцій нового кольору** записи старого можуть отримати `503` (ADR 010).

### Подальші дії

- `Dockerfile`, `.dockerignore`, `deploy/agent.sh`, `deploy/Caddyfile`, unit-файли systemd, інструкція встановлення в `deploy/README.md`.
- `shellcheck deploy/agent.sh` у job `lint` (ADR 012).
- `GET /ready` у контракті (spec, розд. 6.1).
- На staging: сценарії 4–9 spec, вивід — у `docs/`; адреса staging — у README.