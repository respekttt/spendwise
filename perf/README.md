# Вимірювання продуктивності — інструменти

Як міряти, описують [`specs/performance.md`](../specs/performance.md) і [ADR 015](../standards/adr/015-load-profiling-tools.md). Тут лише команди та процедура прогону. Результати лягають у `perf/results/` (поза git). Звіт — `docs/performance-report.md`.

## Що встановити на машині, що вимірює

| Інструмент | Версія | Навіщо |
|---|---|---|
| Bun | 1.4.4 (`packageManager`) | усі скрипти `perf/` |
| Docker | Docker Desktop (перевірено на Engine 29.8.2) | локальний образ, засів, профіль, аналіз БД |
| k6 | 2.4.0 | генератор навантаження на staging (нативний, на PATH) |
| образ `grafana/k6` | `grafana/k6:2.4.0` (та сама версія) | генератор локально: контейнер у мережі Docker із застосунком |
| Node + npx | 22 (ADR 011) | Lighthouse CLI |
| Chrome | будь-яка стабільна; версія потрапляє у звіт Lighthouse | Lighthouse |

k6 на Windows можна поставити з `winget install k6 --source winget` (див. `k6 version`); він потрібен лише для staging. Локальні прогони (`perf:local-load`, `perf:profile`) самі запускають k6 з образу `grafana/k6:2.4.0`.

Скрипти запускаються з кореня репозиторію. Без `make` (у PowerShell) — ті самі `bun run perf:…`.

## Команди

| Команда | Що робить |
|---|---|
| `make seed LEVEL=M SEED=42` | засів в одноразовому контейнері з `IMAGE` у том `spendwise-perf`, файл `/data/perf/perf-M-42.db`; копія пулів — `perf/results/pools/` |
| `make load SCENARIO=typical URL=… RUN=… LEVEL=M` | staging: прогін нативного k6 і `client-latency.js`; результати в `perf/results/<RUN>/` |
| `make local-load SCENARIO=growth LEVEL=S RUN=…` | локально однією командою: еталон, зсув ключів, застосунок і k6 у мережі Docker, затримка клієнта й сервера, `docker stats` |
| `make profile ROUTE="GET /expenses" LEVEL=M` | локально: профіль CPU (Н4 для `ROUTE`), `server-latency.js`, аналіз БД на копії еталона |
| `make db-analysis LEVEL=M` | аналіз запитів E1, R1, R2, E2 на копії еталона в тому (після зсуву ключів), в образі |
| `make lighthouse URL=https://…/` | Н6: mobile і desktop по 3 прогони, медіана |

Змінні: `LEVEL` (`S|M|L|XL`, за замовчуванням `M`), `SEED` (`42`), `SCENARIO` (`typical|peak|growth|routes|soak` для Н1–Н5), `URL`, `RUN` (мітка прогону; за замовчуванням `<SCENARIO>-<LEVEL>`, тож для повторів задавайте свою, наприклад `typical-M-1`), `ROUTE` (для `routes` і `profile`), `POOLS` (за замовчуванням `perf/results/pools/perf-<LEVEL>-<SEED>.db.pools.json`). Образ — змінна оточення `IMAGE`, за замовчуванням `ghcr.io/respekttt/spendwise:main`. Команди друкують образ, його digest і `GIT_SHA`.

### `perf:seed` — засів

```powershell
bun run perf:seed --level S --seed 42 --db C:\tmp\perf-S-42.db            # файл на цій машині
bun run perf:seed --level M --seed 42 --volume spendwise-perf             # у том, в образі
bun run perf:seed --level M --seed 42 --today 2026-12-05 --volume spendwise-perf
```

Скрипт друкує рядок `level=… seed=… today=… checksum=…`. Дати засіву рахуються від `today`: якщо його не задано, береться поточна київська дата, обчислена один раз. Тому однакову логічну суму дає лише однакова трійка (рівень, зерно, `today`). Файл БД не має існувати. Пули id (`PUT`, `DELETE`, категорії без «Інше», id «Інше») лягають у файл `<БД>.pools.json` поруч з БД. Розмір пулу `DELETE`: для S — 100, для M, L і XL — 2 640, бо Н4 для `DELETE` дає 2 400 видалень.

Ключі ідемпотентності засіву мають `created_at` у вікні не ширше 23 год до 00:00 UTC дня `today` (spec 4.1). Перед кожним прогоном копія еталона зсувається так, щоб найновіший ключ був за 1 хв до поточного моменту (`--shift-keys`, нижче), тож жоден ключ не прострочується за прогін.

```powershell
bun run perf:seed --shift-keys --db C:\tmp\spendwise.db                    # на копії еталона, now — поточний час
bun run perf:seed --shift-keys --db C:\tmp\spendwise.db --now 2026-12-05T12:00:00Z
```

Зсув змінює лише `idempotency_keys.created_at`, в одній транзакції, і друкує кількість ключів, найстаріший і найновіший `created_at`. Еталони, засіяні попередньою версією `seed.js` (ключі старші за `today − 2 доби`, вікно ширше за 23 год), зсув відмовляється обробляти: їх треба засіяти заново. Сам еталон не зсувається, лише копія, що стає `spendwise.db`: логічна сума еталона та сама.

### `perf:load` — прогін k6

Нативний k6 з PATH, для staging. Локально — `perf:local-load` (нижче), він викликає той самий код з k6 у контейнері.

```powershell
bun run perf:load --scenario typical --url $URL --run typical-M-1 --pools perf/results/pools/perf-M-42.db.pools.json
bun run perf:load --scenario routes --route "GET /expenses" --url $URL --run routes-L-1 --pools …
bun run perf:load --scenario typical --short …                                    # перевірка інструмента: 20 с, сходинки по 5 с
```

Прогрів (`--warmup`) — 30 с, у `--short` — 5 с; явно заданий має пріоритет. Якщо прогрів не коротший за сценарій, а для `peak` — за першу сходинку, скрипт зупиняється до запуску k6: інакше всі запити потрапили б у прогрів і таблиці були б порожні. Тому для `peak --short` (сходинки по 5 с) прогрів треба задати явно, наприклад `--warmup 2`.

У `perf/results/<RUN>/` з'являються:

- `summary.json` — версія на початку, час старту й кінця (UTC), сходинки, кількість запланованих, виконаних і пропущених ітерацій, кількість `404`, ознака `valid` і причини недійсності;
- `points.json` — сирі точки k6 (`--out json`); приблизно 3,3 КБ на запит: Н1 (3 000 запитів) — ~10 МБ, повний Н2 (~47 100) — ~150 МБ;
- `client-latency.json` — p50/p95/p99/max за маршрутом і загалом, коди, частка помилок і тайм-аутів, а по сходинках ще й досягнута частота та частка пропущених ітерацій;
- локально ще `server.log` і `server-latency.json` (логи контейнера застосунку за проміжок прогону) та `stats.txt` — потоковий `docker stats` контейнерів застосунку й k6, кожен рядок з часом UTC: `<час> <контейнер> <CPU %> <пам'ять>`.

Прогін недійсний, якщо: `GET /version` наприкінці інший або не відповів; трапився хоч один `404`; вичерпано пул `DELETE`; для сталих сценаріїв `dropped_iterations > 0`. Для `peak` діє аварійна зупинка: помилок понад 5 % або пропущених понад 5 % запланованих ітерацій. Код виходу k6 у такому разі — 99. Межу визначають після прогону, за `server-latency.json` і `client-latency.json`.

Мітка `RUN` складається лише з `[A-Za-z0-9._:-]`. `perf-<RUN>-<n>` разом має вкладатися в 64 символи: це вимога сервера до `X-Process-Id`. Якщо мітка не проходить, `load.js` зупиняється з поясненням.

### `perf:server-latency`, `perf:client-latency`

```powershell
bun run perf:server-latency --run peak-M-1                 # perf/results/peak-M-1/server.log і summary.json
bun run perf:server-latency --run peak-M-1 --log C:\Users\me\perf-peak-M-1.log
bun run perf:client-latency --run peak-M-1
```

Обидва скрипти рахують перцентилі методом nearest-rank (`perf/stats.js`), відкидають перші 30 с від старту з `summary.json` (`--warmup`; `perf:load`, `perf:local-load` і `perf:profile` у `--short` передають 5 с) і ділять прогін на вікна сходинок: старт плюс тривалості. Серверний скрипт відбирає рядки за `bpId` з префіксом `perf-<RUN>-`. Метод і URL він бере з `incoming request` того самого `reqId` і зводить URL до шаблону маршруту. Рядки не-JSON пропускає й рахує. Точка k6 має час завершення запиту чи ітерації, тож коли система насичена, повільні ітерації потрапляють у вікно наступної сходинки.

### `perf:profile` — профіль CPU і аналіз БД локально

```powershell
bun run perf:profile --level M --seed 42 --route "GET /expenses"
```

Кроки скрипта (1–2 і запуск контейнера — спільні з `perf:local-load`, `perf/local.js`):

1. Якщо еталона в томі `spendwise-perf` немає, засіває його.
2. Копіює еталон у `spendwise.db` і зсуває на копії `created_at` ключів ідемпотентності (`--shift-keys`).
3. Запускає `spendwise-profile` у мережі `spendwise-perf-net` з `BUN_OPTIONS="--cpu-prof --cpu-prof-md --cpu-prof-dir=/profiles"`. Профілі пишуться в `perf/results/<RUN>/profiles/` на хості.
4. Проганяє Н4 для `ROUTE`: k6 — контейнер `grafana/k6:2.4.0` у тій самій мережі.
5. Рахує `server-latency.json` за логами контейнера.
6. Чекає, поки `GET /ready` з хоста відповість швидше ніж за 1 с (до 120 с): під важким маршрутом сервер ще розбирає чергу. Не дочекався — попередження, і зупинка однаково.
7. Зупиняє контейнер командою `docker stop -t 120` (`SIGTERM`) і друкує код виходу. Код не `0` (наприклад, 137 — `SIGKILL`) — «профіль недійсний», і скрипт завершується з кодом ≠ 0, навіть якщо `.cpuprofile` є.
8. Запускає `db-analysis.js` на копії еталона в тому самому образі.

`.cpuprofile` відкривається в Chrome DevTools (вкладка Performance). `.md` — той самий профіль у markdown. Профіль охоплює весь час життя процесу, разом зі стартом.

### `perf:db-analysis`

```powershell
bun run perf:db-analysis --volume spendwise-perf --db perf/perf-M-42.db    # в образі, БД у томі
bun run perf:db-analysis --db C:\tmp\perf-S-42.db --runs 100               # Bun цієї машини
```

Для E1, R1 (обидва запити), R2 і запитів E2 з ідемпотентністю скрипт збирає (E1 після ADR 016 — два записи: `E1 first page`, перша сторінка з `limit` 50, і `E1 cursor page`, сторінка за курсором приблизно з середини списку):

- `EXPLAIN QUERY PLAN`, використаний індекс і `TEMP B-TREE`;
- `COUNT(*)` з тією самою умовою;
- медіану й p95 для 100 виконань `all()`;
- кількість рядків і байти JSON;
- `journal_mode` і `synchronous` до будь-яких змін.

SQL — ті самі об'єкти `SQL`, що в `server/repositories/sqlite/`. Аналіз іде на копії еталона (`<БД>.analysis` поруч, після аналізу видаляється) після того самого зсуву ключів, що перед прогоном: еталон лише читається. Запити E2 виконуються в `BEGIN IMMEDIATE … ROLLBACK`, а кожен із 100 повторів — у власному `SAVEPOINT … ROLLBACK TO … RELEASE`, тож усі повтори починають з того самого стану. Окремо від медіани й p95 друкується час першого виконання. Для запитів запису — `changes` першого повтору: для `deleteOlderThan` на зсунутій копії це `0`, ключ засіву не прострочений, як і в прогоні. `cutoff` — `now − 24 год`, як у сервера (ADR 010). `today` за замовчуванням — поточна київська дата, як у сервера; R2 бере попередній місяць (`--month`). Результат — `perf/results/db-analysis/<файл>.json`. `.scanstats` перевіряється один раз вручну командою `sqlite3` (ADR 015).

### `perf:lighthouse`

```powershell
bun run perf:lighthouse --url https://74-152-54-45.sslip.io/
```

Скрипт викликає `npx lighthouse@13.7.0` у режимах mobile і `--preset=desktop`, по 3 прогони кожен. JSON і HTML кожного прогону лягають у `perf/results/lighthouse/<час>/`, медіана — у `median.json` (Performance, LCP, TBT, CLS, версія Lighthouse, user agent браузера). Окремо медіану рахує `bun perf/lighthouse-median.js <звіти.json…>`.

## Процедура прогону на staging

Генератор працює на моїй машині (Windows, PowerShell), застосунок — на VM. `make load` до VM не звертається: скрипт знає лише `URL`. Усе, що відбувається на VM, — ручні кроки в сеансі SSH. Нижче `<VM>` — SSH-адреса VM. `URL` — адреса staging зі spec, розд. 3.2.

Команди для VM вставляйте з переносами рядків LF. Якщо скопіювати їх з файлу з CRLF (Windows), `\r` потрапляє в аргументи, і bash ламає `systemctl` (`Unit spendwise-agent.timer\r not found`) і `git`.

### Перед серією

1. **VM:** зупинити таймер агента, щоб деплой не почався посеред серії.

   ```bash
   sudo systemctl stop spendwise-agent.timer
   ```

2. **VM:** записати версію й колір.

   ```bash
   ACTIVE="$(sed -n 's/^ACTIVE=//p' /srv/spendwise/state)"; echo "$ACTIVE"
   ```

   ```bash
   docker exec "spendwise-$ACTIVE" bun -e "console.log(await (await fetch('http://127.0.0.1:3000/version')).text())"
   ```

3. **VM:** зробити резервну копію робочої БД (`VACUUM INTO`; файл призначення не має існувати).

   ```bash
   docker exec "spendwise-$ACTIVE" bun server/db/migrate.js backup /data/spendwise.before-perf.db
   ```

4. **VM:** оновити репозиторій, щоб `perf/` збігався з моєю машиною.

   ```bash
   cd ~/spendwise && git fetch && git checkout <гілка або SHA>
   ```

5. **VM:** засіяти еталони в одноразовому контейнері з тим самим образом, по одному на рівень. `--today` — та сама дата для всіх рівнів серії.

   ```bash
   for L in S M L; do docker run --rm -v /srv/spendwise/data:/data -v ~/spendwise/perf:/app/perf:ro ghcr.io/respekttt/spendwise:main bun perf/seed.js --level "$L" --seed 42 --today 2026-12-05 --db "/data/perf/perf-$L-42.db"; done
   ```

   Записати рядки `level=… checksum=…` у звіт. Еталони, засіяні до появи `--shift-keys`, засіяти заново: у них ключі розкидані ширше за 23 год, і зсув відмовить.

6. **Моя машина:** скопіювати пули.

   ```powershell
   New-Item -ItemType Directory -Force perf/results/pools
   ```

   ```powershell
   scp "<VM>:/srv/spendwise/data/perf/perf-*-42.db.pools.json" perf/results/pools/
   ```

7. **Моя машина:** затримка мережі до VM. `GET /version` 1 раз/с протягом 60 с; нижня межа клієнтської затримки (spec 6).

   ```powershell
   1..60 | ForEach-Object { (Measure-Command { curl.exe -s -o NUL "$URL/version" }).TotalMilliseconds; Start-Sleep -Milliseconds 1000 } | Tee-Object perf/results/network.txt
   ```

### Перед кожним прогоном

1. **VM:** зупинити активний колір, підкласти еталон з потрібного рівня (власник UID 1000, без `-journal`), запустити колір.

   ```bash
   ACTIVE="$(sed -n 's/^ACTIVE=//p' /srv/spendwise/state)"; L=M
   ```

   ```bash
   docker stop -t 30 "spendwise-$ACTIVE"
   ```

   ```bash
   docker run --rm -v /srv/spendwise/data:/data ghcr.io/respekttt/spendwise:main sh -c "rm -f /data/spendwise.db-journal && cp /data/perf/perf-$L-42.db /data/spendwise.db && ls -ln /data/spendwise.db"
   ```

   Зсунути `created_at` ключів ідемпотентності копії так, щоб найновіший був за 1 хв до поточного моменту: TTL рахується від годинника сервера, і без зсуву перший `POST` видалив би засіяні ключі як прострочені (spec 4.3). Записати рядок `shift-keys … keys=… oldest=… newest=…` у звіт.

   ```bash
   docker run --rm -v /srv/spendwise/data:/data -v ~/spendwise/perf:/app/perf:ro ghcr.io/respekttt/spendwise:main bun perf/seed.js --shift-keys --db /data/spendwise.db
   ```

   ```bash
   docker start "spendwise-$ACTIVE"
   ```

2. **VM:** дочекатися `/ready`.

   ```bash
   until docker exec "spendwise-$ACTIVE" bun -e "const r = await fetch('http://127.0.0.1:3000/ready').catch(() => null); process.exit(r?.status === 200 ? 0 : 1)"; do sleep 1; done; echo ready
   ```

3. Пауза 30 с між прогонами (spec 8).

### Під час прогону

1. **VM, окремий сеанс SSH:** ресурси машини.

   ```bash
   vmstat -t 1 | tee ~/perf-<RUN>-vmstat.txt
   ```

2. **VM, ще один сеанс SSH:** ресурси контейнерів.

   ```bash
   while sleep 1; do docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' | sed "s/^/$(date -u +%T) /"; done | tee ~/perf-<RUN>-stats.txt
   ```

3. **Моя машина:** прогін. CPU генератора (Диспетчер завдань або `Get-Counter '\Processor(_Total)\% Processor Time' -SampleInterval 1`) записати окремо (критерій 6).

   ```powershell
   make load SCENARIO=typical URL=$URL LEVEL=M RUN=typical-M-1
   ```

   ```powershell
   bun run perf:load --scenario typical --url $URL --run typical-M-1 --pools perf/results/pools/perf-M-42.db.pools.json
   ```

4. Зупинити `vmstat` і цикл `docker stats` (`Ctrl+C`).

**Прогони L з `GET /expenses`** (Н3, Н4) можуть вичерпати пам'ять VM. Під час прогону стежте за `free -m` у ще одному сеансі SSH (`watch -n 1 free -m`). Якщо колір упав, `docker ps -a` покаже його як `Exited (137)`, а

```bash
docker inspect -f '{{.State.OOMKilled}}' "spendwise-$ACTIVE"
```

— `true`. Прогін тоді недійсний, а сам факт — результат для Г5 (spec 7): запишіть рівень, маршрут, вивід `free -m` і `docker inspect`. Щоб відновити, повторіть кроки з «Перед кожним прогоном»: підкласти еталон, зсунути ключі, запустити колір, дочекатися `/ready`.

### Після прогону

1. **Моя машина:** взяти час старту й кінця з `summary.json`.

   ```powershell
   Get-Content perf/results/typical-M-1/summary.json | ConvertFrom-Json | Select-Object start, end, valid, invalid
   ```

2. **VM:** логи активного кольору за проміжок прогону. Ім'я контейнера береться з `state`; таймер вимкнено, тож колір не змінився.

   ```bash
   ACTIVE="$(sed -n 's/^ACTIVE=//p' /srv/spendwise/state)"
   ```

   ```bash
   docker logs "spendwise-$ACTIVE" --since <start> --until <end + 1 с> > ~/perf-typical-M-1.log 2>&1
   ```

3. **Моя машина:** перенести логи й ресурси, порахувати затримку сервера.

   ```powershell
   scp "<VM>:~/perf-typical-M-1*" perf/results/typical-M-1/
   ```

   ```powershell
   bun run perf:server-latency --run typical-M-1 --log perf/results/typical-M-1/perf-typical-M-1.log
   ```

### Після серії

1. **VM:** повернути БД з резервної копії.

   ```bash
   ACTIVE="$(sed -n 's/^ACTIVE=//p' /srv/spendwise/state)"
   ```

   ```bash
   docker stop -t 30 "spendwise-$ACTIVE"
   ```

   ```bash
   docker run --rm -v /srv/spendwise/data:/data ghcr.io/respekttt/spendwise:main sh -c "rm -f /data/spendwise.db-journal && cp /data/spendwise.before-perf.db /data/spendwise.db"
   ```

   ```bash
   docker start "spendwise-$ACTIVE"
   ```

2. **VM:** увімкнути таймер агента.

   ```bash
   sudo systemctl start spendwise-agent.timer
   ```

3. **Моя машина:** `GET /version` має дорівнювати SHA `main`, такому самому, як на початку серії. Інакше серія недійсна.

   ```powershell
   curl.exe -s "$URL/version"
   ```

4. **Моя машина:** засіяних витрат у БД немає (критерій 7). Результат має бути `0`.

   ```powershell
   ((curl.exe -s "$URL/expenses" | ConvertFrom-Json) | Where-Object { $_.description -like 'perf-seed*' }).Count
   ```

5. **VM (необов'язково):** видалити еталони, коли серію закінчено.

   ```bash
   docker run --rm -v /srv/spendwise/data:/data ghcr.io/respekttt/spendwise:main rm -r /data/perf
   ```

## Локальні прогони (Н3 з XL, Н4)

Той самий образ, БД в іменованому томі, не на диску Windows (spec 6). Для Н4 з профілем — `make profile`, без профілю — одна команда:

```powershell
make local-load SCENARIO=growth LEVEL=L RUN=growth-L-1
```

```powershell
bun run perf:local-load --scenario routes --route "GET /expenses" --level M --run routes-M-1
bun run perf:local-load --scenario growth --level S --short --run growth-S-check     # перевірка інструмента
```

Скрипт:

1. Бере еталон рівня з тому `spendwise-perf` (якщо його немає — засіває) і копіює в `spendwise.db`.
2. Зсуває на копії ключі ідемпотентності (`--shift-keys`).
3. Запускає `spendwise-local` у мережі `spendwise-perf-net` і чекає `/ready`.
4. Запускає k6 з образу `grafana/k6:2.4.0` у тій самій мережі: `BASE_URL=http://spendwise-local:3000`. Паралельно пише потоковий `docker stats` обох контейнерів у `stats.txt`.
5. Знімає логи застосунку за проміжок прогону в `server.log` і рахує `server-latency.json`.
6. Видаляє контейнер застосунку, зокрема коли щось упало.

Чому мережа Docker, а не `localhost`: через проброс портів Docker Desktop клієнтська затримка великих відповідей спотворювалася (на M для `GET /expenses` p95 сервера 90 мс, клієнта 5 с), а контейнер-контейнер різниця «клієнт − сервер» показує саме чергу ([ADR 015](../standards/adr/015-load-profiling-tools.md), «Де працює k6»). Порт `127.0.0.1:3000` на хості лишається лише для перевірки `/ready`. Мережа між прогонами не видаляється.
