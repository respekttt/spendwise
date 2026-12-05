# Перевірка staging: сценарії 4–9, критерії 10–14

Заготовка до [`specs/ci-cd.md`](../specs/ci-cd.md), розд. 7–8. Для кожного пункту — де виконувати (**VM** — по SSH від користувача агента; **Windows** — PowerShell на моїй машині з Bun), що записати і порожнє місце під вивід. Встановлення — [`deploy/README.md`](../deploy/README.md).

Адреса staging: `http://74.152.54.45`, `https://74-152-54-45.sslip.io`.

Команда, яку використовують кілька пунктів, — **стан БД** (VM; `<колір>` — `ACTIVE` з `/srv/spendwise/state`), лише читає:

```bash
docker exec spendwise-<колір> bun -e "const { Database } = require('bun:sqlite'); const db = new Database('/data/spendwise.db', { readonly: true }); for (const r of db.query(\"SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name\").all()) console.log(r.type, r.name); console.log(db.query('SELECT id, name FROM schema_migrations ORDER BY id').all()); console.log('Інше:', db.query('SELECT count(*) AS n FROM categories WHERE is_default = 1').get().n)"
```

---

## Сценарій 7. Новий staging (перший деплой на порожньому `data/`)

Виконується під час встановлення, розд. 8 `deploy/README.md`, до будь-яких інших сценаріїв.

1. **VM:** `ls -la /srv/spendwise/data` до увімкнення таймера (порожньо, крім `backups/`).
2. **VM:** `journalctl -u spendwise-agent --since today` після першого запуску.
3. **VM:** стан БД (команда вгорі).
4. **Windows:** `curl.exe -s http://74.152.54.45/categories`

**Записати:** рядки агента `[3]`…`[9]`; міграції `0001`–`0003` у `schema_migrations`; «Інше» рівно `1`.

```text
# 2026-12-05 13:10 UTC
$ ls -la /srv/spendwise/data
total 12
drwxr-xr-x 3 denys denys 4096 Dec  5 13:09 .
drwxr-xr-x 4 denys denys 4096 Dec  5 13:09 ..
drwxr-xr-x 2 denys denys 4096 Dec  5 13:09 backups

$ journalctl -u spendwise-agent --since today   # рядки агента
2026-12-05T13:10:38Z [1] -: docker pull ghcr.io/respekttt/spendwise:main
2026-12-05T13:10:39Z [1] -: новий digest ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e (активний: немає)
2026-12-05T13:10:39Z [3] blue: запуск з ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e
2026-12-05T13:10:40Z [4] blue: чекаю GET /ready → 200 до 60 с
2026-12-05T13:10:42Z [4] blue: ready
2026-12-05T13:10:42Z [5] blue: міграції індексів
2026-12-05T13:10:42Z [5] blue: migrate index: 0003-index-initial.sql
2026-12-05T13:10:42Z [6] blue: upstream.caddy → reverse_proxy spendwise-blue:3000, caddy reload
2026-12-05T13:10:42Z [6] blue: трафік на blue, state записано
2026-12-05T13:10:43Z [8] blue: migrate data: нічого застосовувати
2026-12-05T13:10:43Z [9] blue: готово: ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e

$ cat /srv/spendwise/state
ACTIVE=blue
DIGEST=ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e
PREVIOUS_DIGEST=

$ стан БД (spendwise-blue)
index categories_single_default
index expenses_category_spent_at
index expenses_spent_at
index idempotency_keys_created_at
table categories
table expenses
table idempotency_keys
table schema_migrations
[
  {
    id: 1,
    name: "0001-schema-initial.sql",
  }, {
    id: 2,
    name: "0002-seed-default-category.sql",
  }, {
    id: 3,
    name: "0003-index-initial.sql",
  }
]
Інше: 1

PS> curl.exe -s http://74.152.54.45/categories
[{"id":1,"name":"Інше","limit_amount":null,"is_default":true}]
```

## Сценарій 4. Мердж зеленого PR → staging за ≤ 5 хв

1. Злити зелений PR у `main` (будь-яка зміна, напр. документ).
2. **Windows:** коли `publish` завершився — його час і SHA коміту:

   ```powershell
   gh run list --workflow CI --branch main --limit 1
   ```

   ```powershell
   gh run view <id> --json headSha,jobs --jq '.headSha, (.jobs[] | select(.name == \"publish\") | .completedAt)'
   ```

3. **VM:** `journalctl -u spendwise-agent -f` — дочекатися `[6] … трафік на …`.
4. **Windows:** `curl.exe -s http://74.152.54.45/version`

**Записати:** повний SHA коміту `main`, `completedAt` job `publish`, час рядка `[6]` агента, різницю (≤ 5 хв), вивід `/version` (повний SHA має починатися з нього).

```text
# 2026-12-05 13:17 UTC — мердж PR #6 (merge commit)
PS> gh run list --workflow CI --branch main --limit 1
completed	success	Merge pull request #6 from respekttt/task4-cd	CI	main	push	47524178629	45s	2026-12-05T13:17:20Z

PS> gh run view 47524178629 --json headSha,jobs --jq '.headSha, (.jobs[] | select(.name == "publish") | .completedAt)'
5c331cabf461486170d8b1e5a5e78436019cb497
2026-12-05T13:18:04Z

$ journalctl -u spendwise-agent -f   # рядки агента
2026-12-05T13:17:23Z [1] blue: docker pull ghcr.io/respekttt/spendwise:main
2026-12-05T13:17:25Z [8] blue: migrate data: нічого застосовувати
2026-12-05T13:18:24Z [1] blue: docker pull ghcr.io/respekttt/spendwise:main
2026-12-05T13:18:27Z [1] blue: новий digest ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2 (активний: ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e)
2026-12-05T13:18:27Z [2] blue: резервна копія /data/backups/20261205T131827Z-ce48aa6.db
2026-12-05T13:18:27Z [3] green: запуск з ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2
2026-12-05T13:18:29Z [4] green: чекаю GET /ready → 200 до 60 с
2026-12-05T13:18:30Z [4] green: ready
2026-12-05T13:18:30Z [5] green: міграції індексів
2026-12-05T13:18:30Z [5] green: migrate index: нічого застосовувати
2026-12-05T13:18:30Z [6] green: upstream.caddy → reverse_proxy spendwise-green:3000, caddy reload
2026-12-05T13:18:30Z [6] green: трафік на green, state записано
2026-12-05T13:18:30Z [7] blue: пауза 10 с, docker stop -t 30
2026-12-05T13:18:41Z [8] green: migrate data: нічого застосовувати
2026-12-05T13:18:41Z [9] green: готово: ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2
2026-12-05T13:19:31Z [1] green: docker pull ghcr.io/respekttt/spendwise:main
2026-12-05T13:19:33Z [8] green: migrate data: нічого застосовувати

publish completedAt 13:18:04Z → [6] трафік на green 13:18:30Z: 26 с (≤ 5 хв)

PS> curl.exe -s http://74.152.54.45/version
5c331ca
```

## Сценарій 5. Деплой під навантаженням (критерії 10, 12)

Потрібен новий digest. Два способи:

- **a)** злити ще один PR (як сценарій 4);
- **b)** без мерджу: на VM `sudo systemctl stop spendwise-agent.timer`, потім вручну розгорнути попередню версію — `IMAGE=ghcr.io/respekttt/spendwise:<повний SHA попереднього коміту main> /opt/spendwise/agent.sh`; після прогону `sudo systemctl start spendwise-agent.timer` поверне `main` (ще один деплой, його можна виміряти так само).

Порядок:

1. **VM**, окремий сеанс SSH — пам'ять усіх контейнерів раз на секунду, з сумою (`TOTAL`) у кожному зразку:

   ```bash
   while sleep 1; do docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | awk -v t="$(date -u +%T)" '{ v = $2; m = 1; if (v ~ /GiB/) m = 1024; else if (v ~ /KiB/) m = 1 / 1024; else if (v ~ /[0-9]B$/) m = 1 / 1048576; sub(/[A-Za-z]+$/, "", v); s += v * m; print t, $1, $2 } END { printf "%s TOTAL %.1fMiB\n", t, s }'; done | tee ~/stats-scenario5.txt
   ```

2. **Windows** — запустити до деплою, тривалість з запасом (pull + до 60 с `/ready` + 10 с паузи):

   ```powershell
   bun scripts/blue-green-check.js --url http://74.152.54.45 --seconds 180
   ```

   ```powershell
   "exit=$LASTEXITCODE"
   ```

3. Запустити деплой (a або b), дочекатися `[9] … готово` у `journalctl -u spendwise-agent -f`.
4. Після завершення скрипта — **VM:** зупинити цикл `Ctrl+C`, пік:

   ```bash
   grep TOTAL ~/stats-scenario5.txt | sort -k3 -g | tail -n 1
   ```

**Записати:** повний вивід скрипта (коди `GET`, найбільший інтервал між `GET` ≤ 200 мс з точністю до затримки мережі, послідовність SHA з часом, коди `POST`, `OK`/`FAIL`, `exit=0`); рядки агента з часом `[6]`; пік `TOTAL` (критерій 12: ≤ 887 МіБ).

Якщо в PowerShell кирилиця нечитабельна: `[Console]::OutputEncoding = [Text.UTF8Encoding]::new()`.

Тестові витрати лишаються в БД staging; знайти їх — за позначкою з виводу (`description` починається з `blue-green-check <час> <id>`).

```text
# 2026-12-05 13:17–13:27 UTC, деплой — спосіб a) (мердж PR #6, сценарій 4)
PS> bun scripts/blue-green-check.js --url http://74.152.54.45 --seconds 600
старт 2026-12-05T13:17:06.246Z: http://74.152.54.45, 600 с
позначка прогону: "blue-green-check 2026-12-05T13:17:06.246Z 2fb878b7"
GET /version за кодами: {"200":3000}
найбільший інтервал між GET: 330 мс
послідовність SHA:
  2026-12-05T13:17:06.385Z  ce48aa6
  2026-12-05T13:18:30.235Z  5c331ca
POST /expenses: надіслано 600, відповіді за кодами (з повторами): {"201":600}
OK   getOnly200
OK   shaChangedOnce
OK   shaNotReturned
OK   postOnly201or503
OK   postNoUnexpected
OK   expensesExactlyOnce
сценарій 5: виконано
exit=0
```

```text
# рядки агента цього деплою
2026-12-05T13:18:24Z [1] blue: docker pull ghcr.io/respekttt/spendwise:main
2026-12-05T13:18:27Z [1] blue: новий digest ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2 (активний: ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e)
2026-12-05T13:18:27Z [2] blue: резервна копія /data/backups/20261205T131827Z-ce48aa6.db
2026-12-05T13:18:27Z [3] green: запуск з ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2
2026-12-05T13:18:29Z [4] green: чекаю GET /ready → 200 до 60 с
2026-12-05T13:18:30Z [4] green: ready
2026-12-05T13:18:30Z [5] green: міграції індексів
2026-12-05T13:18:30Z [5] green: migrate index: нічого застосовувати
2026-12-05T13:18:30Z [6] green: upstream.caddy → reverse_proxy spendwise-green:3000, caddy reload
2026-12-05T13:18:30Z [6] green: трафік на green, state записано
2026-12-05T13:18:30Z [7] blue: пауза 10 с, docker stop -t 30
2026-12-05T13:18:41Z [8] green: migrate data: нічого застосовувати
2026-12-05T13:18:41Z [9] green: готово: ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2

$ grep TOTAL ~/stats-scenario5.txt | sort -k3 -g | tail -n 1
13:18:38 TOTAL 139.6MiB
```

## Сценарій 6. Невдалий деплой (критерій 10)

Образ, у якому структурна міграція падає, **не** потрапляє в `main`: його збирають на VM з образу `main` і передають агенту через `IMAGE`. Агент порівнює й запускає образи за digest (`RepoDigests`), а локально зібраний образ digest має лише після push у реєстр, тому — тимчасовий реєстр на loopback (`127.0.0.1`, ззовні недоступний).

1. **VM:**

   ```bash
   sudo systemctl stop spendwise-agent.timer
   ```

   ```bash
   docker run -d --name registry-tmp -p 127.0.0.1:5000:5000 registry:2
   ```

   ```bash
   printf 'FROM ghcr.io/respekttt/spendwise:main\nUSER root\nRUN echo "NOT SQL;" > server/db/migrations/0004-schema-broken.sql\nUSER bun\n' | docker build -t localhost:5000/spendwise:broken -
   ```

   ```bash
   docker push localhost:5000/spendwise:broken
   ```

2. **Windows**, паралельно — `bun scripts/blue-green-check.js --url http://74.152.54.45 --seconds 120` (очікується `exit=1` лише через `shaChangedOnce`: SHA не змінюється; решта — `OK`).
3. **VM:**

   ```bash
   IMAGE=localhost:5000/spendwise:broken /opt/spendwise/agent.sh; echo "exit=$?"
   ```

   ```bash
   cat /srv/spendwise/state /srv/spendwise/caddy/etc/upstream.caddy
   ```

4. **Windows:** `curl.exe -s http://74.152.54.45/version` — старий SHA.
5. **VM**, прибрати:

   ```bash
   docker rm -f registry-tmp
   ```

   ```bash
   docker image rm localhost:5000/spendwise:broken
   ```

   ```bash
   rm -f /srv/spendwise/failed
   ```

   ```bash
   sudo systemctl start spendwise-agent.timer
   ```

**Записати:** вивід агента (`[4] … НЕВДАЧА`, рядок `fatal` з `0004-schema-broken.sql`, `exit=1`); `state` і `upstream.caddy` без змін; `/version` до й після; вивід `blue-green-check.js`.

```text
# 2026-12-05 13:11 UTC
PS> curl.exe -s http://74.152.54.45/version   # до
ce48aa6

$ IMAGE=localhost:5000/spendwise:broken /opt/spendwise/agent.sh; echo "exit=$?"
2026-12-05T13:11:26Z [1] blue: docker pull localhost:5000/spendwise:broken
2026-12-05T13:11:26Z [1] blue: новий digest localhost:5000/spendwise@sha256:d26d5f00aea790223bb59838db6e69dcc9c2f74423b5f4ae977e10611faa5ca4 (активний: ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e)
2026-12-05T13:11:26Z [2] blue: резервна копія /data/backups/20261205T131126Z-ce48aa6.db
2026-12-05T13:11:27Z [3] green: запуск з localhost:5000/spendwise@sha256:d26d5f00aea790223bb59838db6e69dcc9c2f74423b5f4ae977e10611faa5ca4
2026-12-05T13:11:28Z [4] green: чекаю GET /ready → 200 до 60 с
2026-12-05T13:12:28Z [4] green: НЕВДАЧА: GET /ready не дав 200 за 60 с; останні рядки логу кольору:
{"level":60,"time":1796476288420,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476289072,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476289745,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476290522,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476291678,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476293641,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476297290,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476304085,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476317243,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
{"level":60,"time":1796476343212,"pid":1,"hostname":"55e72f4753c3","err":{"type":"Error","message":"міграція 0004-schema-broken.sql: near \"NOT\": syntax error","stack":"SQLiteError: міграція 0004-schema-broken.sql: near \"NOT\": syntax error\n    at run (unknown)\n    at run (bun:sqlite:318:19)\n    at migrate (/app/server/db/migrate.js:101:12)\n    at openDb (/app/server/db/index.js:18:5)\n    at openCheckedDb (/app/server/db/index.js:35:14)\n    at /app/server/main.js:66:10","code":"SQLITE_ERROR","errno":1,"byteOffset":0},"dbPath":"/data/spendwise.db","msg":"database unavailable"}
2026-12-05T13:12:28Z [4] green: колір видалено, трафік лишається на blue
exit=1

$ cat /srv/spendwise/state /srv/spendwise/caddy/etc/upstream.caddy
ACTIVE=blue
DIGEST=ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e
PREVIOUS_DIGEST=
reverse_proxy spendwise-blue:3000

PS> curl.exe -s http://74.152.54.45/version   # після
ce48aa6

PS> bun scripts/blue-green-check.js --url http://74.152.54.45 --seconds 120
старт 2026-12-05T13:11:20.219Z: http://74.152.54.45, 120 с
позначка прогону: "blue-green-check 2026-12-05T13:11:20.220Z 2aad1c32"
GET /version за кодами: {"200":600}
найбільший інтервал між GET: 222 мс
послідовність SHA:
  2026-12-05T13:11:20.359Z  ce48aa6
POST /expenses: надіслано 120, відповіді за кодами (з повторами): {"201":120}
OK   getOnly200
FAIL shaChangedOnce
OK   shaNotReturned
OK   postOnly201or503
OK   postNoUnexpected
OK   expensesExactlyOnce
сценарій 5: НЕ виконано
exit=1
```

## Сценарій 8. Наявна БД зі старого `schema.sql`

БД створюється на VM фікстурою `tests/fixtures/schema-065d72a.sql` (той самий `schema.sql`, що в `main` до Завдання 4) з одним рядком даних і підкладається активному кольору. Поточна БД staging зберігається поруч.

1. **VM:**

   ```bash
   sudo systemctl stop spendwise-agent.timer
   ```

   ```bash
   ACTIVE="$(sed -n 's/^ACTIVE=//p' /srv/spendwise/state)"
   ```

   ```bash
   docker stop "spendwise-$ACTIVE"
   ```

   ```bash
   docker run --rm -v /srv/spendwise/data:/data --entrypoint mv ghcr.io/respekttt/spendwise:main /data/spendwise.db /data/spendwise.before-scenario8.db
   ```

   ```bash
   docker run --rm -v /srv/spendwise/data:/data -v ~/spendwise/tests/fixtures:/fx:ro ghcr.io/respekttt/spendwise:main bun -e "const { Database } = require('bun:sqlite'); const db = new Database('/data/spendwise.db'); db.run(require('node:fs').readFileSync('/fx/schema-065d72a.sql', 'utf8')); const other = db.query('SELECT id FROM categories WHERE is_default = 1').get().id; db.query(\"INSERT INTO expenses (category_id, amount, description, spent_at) VALUES (?, 12.5, 'сценарій 8', '2026-12-01')\").run(other); db.close()"
   ```

   ```bash
   docker start "spendwise-$ACTIVE"
   ```

   ```bash
   docker exec "spendwise-$ACTIVE" bun server/db/migrate.js index
   ```

   ```bash
   docker exec "spendwise-$ACTIVE" bun server/db/migrate.js data
   ```

2. **VM:** стан БД (команда вгорі) — порівняти зі сценарієм 7: ті самі таблиці, індекси, `schema_migrations`.
3. **Windows:** `curl.exe -s http://74.152.54.45/ready`, `curl.exe -s http://74.152.54.45/expenses` — витрата «сценарій 8» на місці.
4. **VM:** `sudo systemctl start spendwise-agent.timer`. Повернути попередню БД (необов'язково) — ті самі кроки `stop` / `mv` / `start`.

**Записати:** стан БД до старту (без `schema_migrations`) і після; рядок старту кольору (`docker logs --tail 5 spendwise-$ACTIVE`); відповіді `/ready` і `/expenses`.

```text
# 2026-12-05 13:13 UTC
$ стан БД до старту (тимчасовий контейнер)
index categories_single_default
index expenses_category_spent_at
index expenses_spent_at
index idempotency_keys_created_at
table categories
table expenses
table idempotency_keys

$ docker logs --tail 5 spendwise-blue; migrate.js index; migrate.js data
{"level":30,"time":1796476401190,"pid":1,"hostname":"5252c5d60c15","reqId":"9ddd35d0-986b-4338-aca6-83cee0b1292f","bpId":"9ddd35d0-986b-4338-aca6-83cee0b1292f","user":"local","repo":"expenses","method":"list","result":{"rows":120},"msg":"db operation"}
{"level":30,"time":1796476401190,"pid":1,"hostname":"5252c5d60c15","reqId":"9ddd35d0-986b-4338-aca6-83cee0b1292f","bpId":"9ddd35d0-986b-4338-aca6-83cee0b1292f","user":"local","res":{"statusCode":200},"responseTime":0.8990419999754522,"msg":"request completed"}
{"level":30,"time":1796476425375,"pid":1,"hostname":"5252c5d60c15","dbPath":"/data/spendwise.db","msg":"database opened"}
{"level":30,"time":1796476425546,"pid":1,"hostname":"5252c5d60c15","msg":"Server listening at http://127.0.0.1:3000"}
{"level":30,"time":1796476425546,"pid":1,"hostname":"5252c5d60c15","msg":"Server listening at http://172.18.0.3:3000"}
migrate index: 0003-index-initial.sql
migrate data: нічого застосовувати

$ стан БД після (spendwise-blue)
index categories_single_default
index expenses_category_spent_at
index expenses_spent_at
index idempotency_keys_created_at
table categories
table expenses
table idempotency_keys
table schema_migrations
[
  {
    id: 1,
    name: "0001-schema-initial.sql",
  }, {
    id: 2,
    name: "0002-seed-default-category.sql",
  }, {
    id: 3,
    name: "0003-index-initial.sql",
  }
]
Інше: 1

$ diff s7-db.txt s8-after.txt && echo "СХЕМА ТА САМА"
СХЕМА ТА САМА

PS> curl.exe -s http://74.152.54.45/ready
ready
PS> curl.exe -s http://74.152.54.45/expenses
[{"id":1,"category_id":1,"amount":12.5,"description":"сценарій 8","spent_at":"2026-12-01","created_at":"2026-12-05 13:13:35"}]
```

## Сценарій 9. Перезавантаження VM (критерій 14)

1. **Windows:** `curl.exe -s http://74.152.54.45/version`
2. **VM:** `cat /srv/spendwise/state`, `docker ps -a --format '{{.Names}}\t{{.Status}}'`
3. **VM:** `sudo reboot`
4. Після старту, **VM:**

   ```bash
   docker ps -a --format '{{.Names}}\t{{.Status}}'
   ```

   ```bash
   systemctl list-timers spendwise-agent.timer
   ```

   ```bash
   journalctl -u spendwise-agent -b
   ```

5. **Windows:** `curl.exe -s http://74.152.54.45/version`

**Записати:** `/version` до й після (той самий SHA); `caddy` і активний колір — `Up`, неактивний — `Exited`; перший запуск агента після завантаження (`OnBootSec=30s`) — `[1]` і `[8]`, без нового деплою.

```text
# 2026-12-05 13:14 UTC
PS> curl.exe -s http://74.152.54.45/version   # до
ce48aa6

$ cat /srv/spendwise/state; docker ps -a
ACTIVE=blue
DIGEST=ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e
PREVIOUS_DIGEST=
spendwise-blue	Up 17 seconds
caddy	Up 4 minutes

$ sudo reboot
# після завантаження:
$ docker ps -a; systemctl list-timers spendwise-agent.timer; journalctl -u spendwise-agent -b
spendwise-blue	Up 28 seconds
caddy	Up 28 seconds
NEXT                        LEFT LAST                         PASSED UNIT                  ACTIVATES
Sat 2026-12-05 13:15:39 UTC  49s Sat 2026-12-05 13:14:39 UTC 10s ago spendwise-agent.timer spendwise-agent.service

1 timers listed.
Pass --all to see loaded but inactive timers, too.
Dec 05 13:14:39 spendwise-staging systemd[1]: Starting spendwise-agent.service - spendwise deploy agent (blue-green, ADR 013)...
Dec 05 13:14:39 spendwise-staging agent.sh[1746]: 2026-12-05T13:14:39Z [1] blue: docker pull ghcr.io/respekttt/spendwise:main
Dec 05 13:14:41 spendwise-staging agent.sh[1746]: 2026-12-05T13:14:41Z [8] blue: migrate data: нічого застосовувати
Dec 05 13:14:41 spendwise-staging systemd[1]: spendwise-agent.service: Deactivated successfully.
Dec 05 13:14:41 spendwise-staging systemd[1]: Finished spendwise-agent.service - spendwise deploy agent (blue-green, ADR 013).

PS> curl.exe -s http://74.152.54.45/version   # після
ce48aa6
```

## Критерій 11. `/version` = SHA коміту `main`

**Windows:**

```powershell
git fetch origin; git rev-parse origin/main; curl.exe -s http://74.152.54.45/version
```

**VM:** `cat /srv/spendwise/state` — `DIGEST` збігається з digest тегу `main`: `docker image inspect --format '{{json .RepoDigests}}' ghcr.io/respekttt/spendwise:main`.

**Записати:** повний SHA починається з `/version`; digest у `state` = digest `main`.

```text
# 2026-12-05 13:20 UTC
PS> git fetch origin; git rev-parse origin/main; curl.exe -s http://74.152.54.45/version
5c331cabf461486170d8b1e5a5e78436019cb497
5c331ca

$ cat /srv/spendwise/state; docker image inspect --format '{{json .RepoDigests}}' ghcr.io/respekttt/spendwise:main
ACTIVE=green
DIGEST=ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2
PREVIOUS_DIGEST=ghcr.io/respekttt/spendwise@sha256:3f6c8b8eb526f888cbcfcba5644975a668a3177c6a6944cb8a092268894adc0e
["ghcr.io/respekttt/spendwise@sha256:4e47ec90b4a3f96b52e5460ee8405f19e93da2dff2766db7320130fb06fbf8d2"]
```

## Критерій 13. Відкриті порти ззовні

**Windows**, коли працюють `caddy` і обидва кольори (напр. під час сценарію 5 між `[6]` і `[7]`) і після нього:

```powershell
22, 80, 443, 3000, 2019 | ForEach-Object { Test-NetConnection 74.152.54.45 -Port $_ -WarningAction SilentlyContinue | Select-Object RemotePort, TcpTestSucceeded }
```

**VM:** `docker ps --format '{{.Names}}\t{{.Ports}}'` (стрілка `->` — лише в `caddy`).

**Записати:** `True` — лише 22, 80, 443; `False` — 3000 (застосунок) і 2019 (admin API Caddy); вивід `docker ps`. Тимчасовий реєстр сценарію 6 на цей момент видалено.

```text
# 2026-12-05 13:18:35–13:20:19 UTC, запуск одразу після [6] трафік на green (13:18:30)
PS> 22, 80, 443, 3000, 2019 | ForEach-Object { Test-NetConnection 74.152.54.45 -Port $_ ... }
RemotePort TcpTestSucceeded
---------- ----------------
        22             True
        80             True
       443             True
      3000            False
      2019            False

$ docker ps -a --format '{{.Names}}\t{{.Ports}}\t{{.Status}}'   # після [9]
spendwise-green	3000/tcp	Up About a minute
spendwise-blue		Exited (0) About a minute ago
caddy	0.0.0.0:80->80/tcp, [::]:80->80/tcp, 0.0.0.0:443->443/tcp, [::]:443->443/tcp, 443/udp, 2019/tcp	Up 6 minutes
```
