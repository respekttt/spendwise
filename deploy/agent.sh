#!/usr/bin/env bash
# Агент деплою blue-green (ADR 013, «Агент»): один запуск — один прохід кроків 1–9.
# Запускає systemd-таймер (spendwise-agent.timer); вручну — той самий файл з іншими змінними, напр.
#   IMAGE=ghcr.io/respekttt/spendwise:<повний SHA> /opt/spendwise/agent.sh
# Кожен крок — рядок у stdout «<UTC-час> [крок] <колір>: <що>»; journald збирає stdout.
set -euo pipefail

ROOT="${ROOT:-/srv/spendwise}"
IMAGE="${IMAGE:-ghcr.io/respekttt/spendwise:main}" # з тегом або @sha256:…
NETWORK="${NETWORK:-spendwise}"
READY_TIMEOUT="${READY_TIMEOUT:-60}"
KEEP_BACKUPS=5

STATE="$ROOT/state"
FAILED="$ROOT/failed" # digest, на якому впали кроки 3–5: ADR 013 «наступна спроба — коли з'явиться інший digest»
UPSTREAM="$ROOT/caddy/etc/upstream.caddy"
case "$IMAGE" in
  *@*) REPO="${IMAGE%@*}" ;;
  *) REPO="${IMAGE%:*}" ;;
esac

log() { printf '%s [%s] %s: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$3"; }

# Тимчасовий файл у тому самому каталозі + mv: читач бачить або старий, або новий вміст.
write_atomic() {
  local tmp
  tmp="$(mktemp "$(dirname "$1")/.$(basename "$1").XXXXXX")"
  printf '%s\n' "$2" >"$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$1"
}

state_get() { [ -f "$STATE" ] && sed -n "s/^$1=//p" "$STATE" || true; }

exec 9>"$ROOT/agent.lock"
if ! flock -n 9; then
  log lock - "інший запуск ще працює, вихід"
  exit 0
fi

ACTIVE="$(state_get ACTIVE)"
DIGEST="$(state_get DIGEST)"

# Крок 1. Digest, а не тег: тег рухається, а колір має перезапускатися з того самого образу.
log 1 "${ACTIVE:--}" "docker pull $IMAGE"
docker pull -q "$IMAGE" >/dev/null
NEW_DIGEST="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE" |
  grep -F "$REPO@" | head -n 1 || true)"
if [ -z "$NEW_DIGEST" ]; then
  log 1 "${ACTIVE:--}" "у $IMAGE немає RepoDigests для $REPO"
  exit 1
fi

if [ "$NEW_DIGEST" = "$DIGEST" ] || [ "$NEW_DIGEST" = "$(cat "$FAILED" 2>/dev/null || true)" ]; then
  [ "$NEW_DIGEST" = "$DIGEST" ] || log 1 "${ACTIVE:--}" "$NEW_DIGEST уже не вдався, чекаю інший digest"
  if [ -n "$ACTIVE" ]; then
    out="$(docker exec "spendwise-$ACTIVE" bun server/db/migrate.js data)"
    log 8 "$ACTIVE" "$out"
  fi
  exit 0
fi
log 1 "${ACTIVE:--}" "новий digest $NEW_DIGEST (активний: ${DIGEST:-немає})"

if [ "$ACTIVE" = blue ]; then
  NEW=green
else
  NEW=blue # зокрема перший запуск (ACTIVE порожній): кроків 2 і 7 немає
fi

# Крок 2. Резервна копія з активного кольору; лишаються KEEP_BACKUPS останніх.
if [ -n "$ACTIVE" ]; then
  sha="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "spendwise-$ACTIVE" |
    sed -n 's/^GIT_SHA=//p')"
  backup="/data/backups/$(date -u +%Y%m%dT%H%M%SZ)-${sha:-unknown}.db"
  log 2 "$ACTIVE" "резервна копія $backup"
  docker exec "spendwise-$ACTIVE" bun server/db/migrate.js backup "$backup" >/dev/null
  # Файли належать користувачу образу, тож видаляє їх процес у контейнері.
  docker exec "spendwise-$ACTIVE" sh -c \
    "ls -1t /data/backups/*.db | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f --"
fi

# Невдача на кроках 3–5: трафік і state не чіпаємо, новий колір зупиняємо й видаляємо.
fail() {
  log "$1" "$NEW" "НЕВДАЧА: $2; останні рядки логу кольору:"
  docker logs --tail 20 "spendwise-$NEW" 2>&1 || true
  docker rm -f "spendwise-$NEW" >/dev/null 2>&1 || true
  write_atomic "$FAILED" "$NEW_DIGEST"
  log "$1" "$NEW" "колір видалено, трафік лишається на ${ACTIVE:-upstream.caddy без змін}"
  exit 1
}

# Крок 3. Без -p: порт кольору бачить лише caddy у мережі $NETWORK (ufw не захищає опубліковані порти).
log 3 "$NEW" "запуск з $NEW_DIGEST"
docker rm -f "spendwise-$NEW" >/dev/null 2>&1 || true
docker run -d --name "spendwise-$NEW" --network "$NETWORK" --restart unless-stopped \
  -v "$ROOT/data:/data" "$NEW_DIGEST" >/dev/null || fail 3 "docker run"

# Крок 4. Ненульовий код, поки колір стартує, — очікуваний: умова until не зупиняє set -e.
log 4 "$NEW" "чекаю GET /ready → 200 до ${READY_TIMEOUT} с"
deadline=$((SECONDS + READY_TIMEOUT))
until docker exec "spendwise-$NEW" bun -e \
  "const r = await fetch('http://127.0.0.1:3000/ready', { signal: AbortSignal.timeout(2000) }).catch(() => null); process.exit(r?.status === 200 ? 0 : 1)" \
  >/dev/null 2>&1; do
  [ "$SECONDS" -lt "$deadline" ] || fail 4 "GET /ready не дав 200 за ${READY_TIMEOUT} с"
  sleep 1
done
log 4 "$NEW" "ready"

# Крок 5. Індекси — після /ready, до перемикання (ADR 014).
log 5 "$NEW" "міграції індексів"
out="$(docker exec "spendwise-$NEW" bun server/db/migrate.js index 2>&1)" || fail 5 "$out"
log 5 "$NEW" "$out"

# Крок 6. Перемикання; caddy reload атомарний, а файл пишемо через mv.
previous_upstream="$(cat "$UPSTREAM")"
expected="reverse_proxy spendwise-$NEW:3000"
log 6 "$NEW" "upstream.caddy → $expected, caddy reload"
write_atomic "$UPSTREAM" "$expected"
if ! docker exec caddy caddy reload --config /etc/caddy/Caddyfile ||
  [ "$(docker exec caddy cat /etc/caddy/upstream.caddy)" != "$expected" ]; then
  # Другу умову ловить файл, змонтований окремо (старий inode): reload пройшов би, трафік — ні.
  write_atomic "$UPSTREAM" "$previous_upstream"
  docker exec caddy caddy reload --config /etc/caddy/Caddyfile || true
  docker rm -f "spendwise-$NEW" >/dev/null 2>&1 || true
  log 6 "$NEW" "НЕВДАЧА перемикання: upstream.caddy повернуто, колір видалено"
  exit 1
fi
write_atomic "$STATE" "ACTIVE=$NEW
DIGEST=$NEW_DIGEST
PREVIOUS_DIGEST=$DIGEST"
rm -f "$FAILED"
log 6 "$NEW" "трафік на $NEW, state записано"

# Крок 7. Старий колір доробляє запити й зупиняється; не видаляється (відкат, ADR 013).
if [ -n "$ACTIVE" ]; then
  log 7 "$ACTIVE" "пауза 10 с, docker stop -t 30"
  sleep 10
  docker stop -t 30 "spendwise-$ACTIVE" >/dev/null
fi

# Крок 8. Міграції даних після перемикання. Через змінну: збій $(…) в аргументі set -e не помітив би.
out="$(docker exec "spendwise-$NEW" bun server/db/migrate.js data)"
log 8 "$NEW" "$out"

# Крок 9. Лишаються образи активного й попереднього digest; решта образів репозиторію — геть.
docker image ls --digests --format '{{.Repository}}@{{.Digest}}' "$REPO" | sort -u |
  while read -r ref; do
    case "$ref" in *@sha256:*) ;; *) continue ;; esac
    if [ "$ref" != "$NEW_DIGEST" ] && [ "$ref" != "$DIGEST" ]; then
      log 9 - "видаляю образ $ref"
      docker image rm "$ref" >/dev/null || log 9 - "не видалено $ref (використовується?)"
    fi
  done
docker image prune -f >/dev/null
log 9 "$NEW" "готово: $NEW_DIGEST"
