# Встановлення staging на VM

Від порожньої машини до першого деплою. Рішення й причини — [ADR 013](../standards/adr/013-cd-blue-green-single-vm.md), вимоги — [`specs/ci-cd.md`](../specs/ci-cd.md), розд. 4, 6.

Машина: Ubuntu 24.04, Docker уже встановлено, користувач у групі `docker` (spec, розд. 4). Команди виконує **цей користувач** по SSH; `sudo` — лише там, де він написаний. Кожна команда — окремо, у тому самому сеансі shell (змінні з розд. 1 потрібні далі).

| Файл у репозиторії | Де на машині |
|---|---|
| `deploy/agent.sh` | `/opt/spendwise/agent.sh` |
| `deploy/spendwise-agent.service`, `.timer` | `/etc/systemd/system/` |
| `deploy/Caddyfile` | `/srv/spendwise/caddy/etc/Caddyfile` |
| `deploy/upstream.initial.caddy` | `/srv/spendwise/caddy/etc/upstream.caddy` (лише під час встановлення; далі файл пише агент) |

## 1. Змінні

Користувач агента — той, від якого ви зараз працюєте; він має бути в групі `docker` і не root:

```bash
AGENT_USER="$(id -un)"
```

```bash
id -nG "$AGENT_USER"
```

У виводі має бути `docker`.

```bash
IMAGE=ghcr.io/respekttt/spendwise:main
```

```bash
CADDY_IMAGE=caddy:2.11.9
```

## 2. Файли з репозиторію

Репозиторій публічний, ключі не потрібні:

```bash
git clone https://github.com/respekttt/spendwise.git ~/spendwise
```

Поки PR #6 не злитий, тека `deploy/` є лише на гілці `task4-cd` (після мерджу цей крок зайвий):

```bash
git -C ~/spendwise switch task4-cd
```

## 3. Анонімний pull з GHCR

Агент тягне образ без облікових даних (ADR 013, «Реєстр»). Перевірка, що це досі так:

```bash
docker logout ghcr.io
```

```bash
docker pull "$IMAGE"
```

Якщо pull просить автентифікацію — пакет став приватним; агент не працюватиме, доки пакет не стане знову публічним.

## 4. UID процесу в образі

```bash
docker run --rm "$IMAGE" id
```

Очікується `uid=1000(bun) gid=1000(bun) …` (перевірено для образу з `oven/bun:1.4.4`). Записати числа з виводу:

```bash
IMAGE_UID="$(docker run --rm "$IMAGE" id -u)"
```

```bash
IMAGE_GID="$(docker run --rm "$IMAGE" id -g)"
```

## 5. Каталоги й власники

```bash
sudo mkdir -p /srv/spendwise/{data,data/backups,caddy/data,caddy/config,caddy/etc}
```

`/srv/spendwise` і `caddy/etc/` — користувачу агента: він пише `state`, `agent.lock`, `failed` і `upstream.caddy`:

```bash
sudo chown "$AGENT_USER:" /srv/spendwise /srv/spendwise/caddy/etc
```

`data/` — користувачу образу: інакше SQLite у контейнері не створить файл БД і резервні копії. Записується явно, навіть якщо UID збігається з користувачем агента:

```bash
sudo chown -R "$IMAGE_UID:$IMAGE_GID" /srv/spendwise/data
```

```bash
ls -ln /srv/spendwise /srv/spendwise/caddy
```

`caddy/data` і `caddy/config` лишаються за root: Caddy в офіційному образі працює від root.

## 6. Мережа

```bash
docker network create spendwise
```

## 7. Caddy

```bash
cp ~/spendwise/deploy/Caddyfile /srv/spendwise/caddy/etc/Caddyfile
```

```bash
cp ~/spendwise/deploy/upstream.initial.caddy /srv/spendwise/caddy/etc/upstream.caddy
```

`caddy` — **єдиний** контейнер з `-p`. У контейнер монтується **каталог** `caddy/etc` цілим, не окремі файли: агент замінює `upstream.caddy` через `mv`, а файл, змонтований окремо, лишився б прив'язаним до старого inode (ADR 013, «Розкладка»). Томи `data` і `config` зберігають сертифікати між перезапусками:

```bash
docker run -d --name caddy --network spendwise --restart unless-stopped -p 80:80 -p 443:443 -v /srv/spendwise/caddy/data:/data -v /srv/spendwise/caddy/config:/config -v /srv/spendwise/caddy/etc:/etc/caddy "$CADDY_IMAGE"
```

Перевірка: до першого деплою staging відповідає `503 starting`.

```bash
curl -i http://74.152.54.45/
```

```bash
docker logs caddy 2>&1 | grep -i certificate
```

Сертифікат для `74-152-54-45.sslip.io` Caddy отримує сам; якщо не отримав — staging доступний по HTTP за IP (ADR 013, «HTTPS»).

## 8. Агент і systemd

Скрипт належить root, щоб агент не міг змінити сам себе. `install` створює новий файл, а не переписує наявний: так безпечно й тоді, коли агент саме працює (bash читає скрипт по ходу виконання):

```bash
sudo install -D -m 755 ~/spendwise/deploy/agent.sh /opt/spendwise/agent.sh
```

У `.service` підставляється користувач агента:

```bash
sed "s/@AGENT_USER@/$AGENT_USER/" ~/spendwise/deploy/spendwise-agent.service | sudo tee /etc/systemd/system/spendwise-agent.service
```

```bash
sudo install -m 644 ~/spendwise/deploy/spendwise-agent.timer /etc/systemd/system/spendwise-agent.timer
```

```bash
sudo systemctl daemon-reload
```

```bash
sudo systemctl enable --now spendwise-agent.timer
```

Лог агента (кожен крок — рядок `<UTC-час> [крок] <колір>: …`):

```bash
journalctl -u spendwise-agent -f
```

Перший запуск — через ≤ 60 с: `blue`, `/ready`, індекси, `upstream.caddy`, `state`. Далі кожні 60 с агент пише `[1] docker pull` і `[8] migrate data: нічого застосовувати`, доки не з'явиться новий digest.

## 9. Перевірка після першого деплою

```bash
curl http://74.152.54.45/version
```

```bash
curl https://74-152-54-45.sslip.io/version
```

```bash
cat /srv/spendwise/state
```

```bash
docker ps --format '{{.Names}}\t{{.Ports}}'
```

Опубліковані порти (`0.0.0.0:80->80/tcp`, `0.0.0.0:443->443/tcp`) — лише в `caddy`; у `spendwise-blue`/`spendwise-green` — тільки `3000/tcp` без стрілки.

## Порти і `ufw`

`ufw` **не захищає** опубліковані порти контейнерів: Docker перенаправляє трафік у таблиці `nat` раніше, ніж до нього доходять правила `ufw` (ADR 013, Context). Тому `-p`/`--publish` — лише в `caddy`. Не додавайте `-p` кольорам навіть «для налагодження»: порт відкриється в інтернет. До кольору зсередини машини:

```bash
docker exec spendwise-blue bun -e "console.log(await (await fetch('http://127.0.0.1:3000/ready')).text())"
```

## Оновлення `deploy/` на машині

Агент сам себе не оновлює (ADR 013, наслідки); зміни в `deploy/` власник переносить вручну:

```bash
git -C ~/spendwise pull
```

Агент:

```bash
sudo install -D -m 755 ~/spendwise/deploy/agent.sh /opt/spendwise/agent.sh
```

Unit-файли — ті самі команди, що в розд. 8 (`sed … | sudo tee`, `install`), потім:

```bash
sudo systemctl daemon-reload
```

`Caddyfile` (не чіпайте `upstream.caddy`: його веде агент):

```bash
cp ~/spendwise/deploy/Caddyfile /srv/spendwise/caddy/etc/Caddyfile
```

```bash
docker exec caddy caddy reload --config /etc/caddy/Caddyfile
```

Якщо новий `Caddyfile` хибний, `reload` завершується помилкою, а Caddy лишається на старій конфігурації.

## Відкат

**Звичайний шлях** — `git revert` проблемного коміту через PR: після мерджу `publish` дає новий digest, і агент розгортає його тим самим циклом.

**Швидкий** — попередній образ, що лежить на машині (агент не видаляє його на кроці 9). Спершу зупинити таймер, інакше за хвилину агент поверне `main`:

```bash
sudo systemctl stop spendwise-agent.timer
```

```bash
grep PREVIOUS_DIGEST /srv/spendwise/state
```

```bash
IMAGE="$(sed -n 's/^PREVIOUS_DIGEST=//p' /srv/spendwise/state)" /opt/spendwise/agent.sh
```

Це той самий blue-green: резервна копія, новий колір з попереднім образом, `/ready`, перемикання. Таймер — назад, коли в `main` буде виправлення:

```bash
sudo systemctl start spendwise-agent.timer
```

Схема після відкату лишається новішою; за правилом expand → contract (spec, 5.2) старий код з нею працює.

**Повторити digest, що вже не вдався.** Після невдачі на кроках 3–5 агент записує digest у `/srv/spendwise/failed` і не пробує його знову, доки не з'явиться інший (ADR 013). Повторити вручну:

```bash
rm /srv/spendwise/failed
```

**Резервні копії БД** — `/srv/spendwise/data/backups/<UTC-час>-<SHA активної версії>.db`, п'ять останніх. Відновлення з копії — з простоєм і втратою записів після неї, лише якщо дані зіпсовано: зупинити таймер і обидва кольори, скопіювати файл поверх `data/spendwise.db` з власником `$IMAGE_UID:$IMAGE_GID`, запустити активний колір (`docker start spendwise-<колір з state>`).
