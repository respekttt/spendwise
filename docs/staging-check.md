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

```

```text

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

```

## Критерій 11. `/version` = SHA коміту `main`

**Windows:**

```powershell
git fetch origin; git rev-parse origin/main; curl.exe -s http://74.152.54.45/version
```

**VM:** `cat /srv/spendwise/state` — `DIGEST` збігається з digest тегу `main`: `docker image inspect --format '{{json .RepoDigests}}' ghcr.io/respekttt/spendwise:main`.

**Записати:** повний SHA починається з `/version`; digest у `state` = digest `main`.

```text

```

## Критерій 13. Відкриті порти ззовні

**Windows**, коли працюють `caddy` і обидва кольори (напр. під час сценарію 5 між `[6]` і `[7]`) і після нього:

```powershell
22, 80, 443, 3000, 2019 | ForEach-Object { Test-NetConnection 74.152.54.45 -Port $_ -WarningAction SilentlyContinue | Select-Object RemotePort, TcpTestSucceeded }
```

**VM:** `docker ps --format '{{.Names}}\t{{.Ports}}'` (стрілка `->` — лише в `caddy`).

**Записати:** `True` — лише 22, 80, 443; `False` — 3000 (застосунок) і 2019 (admin API Caddy); вивід `docker ps`. Тимчасовий реєстр сценарію 6 на цей момент видалено.

```text

```
