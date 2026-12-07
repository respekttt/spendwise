// Спільне для локальних прогонів profile.js і local-load.js (spec 4.3, 6; ADR 015, «Де працює k6»):
// еталон у томі → копія spendwise.db → зсув ключів копії → застосунок у мережі NETWORK → /ready.
import { join } from 'node:path';
import { docker, ensureNetwork, IMAGE, inImage, NETWORK, VOLUME, waitReady } from './docker.js';

/**
 * Еталон рівня в томі (засів в одноразовому контейнері, якщо його немає) → `/data/spendwise.db`,
 * зсув ключів ідемпотентності копії (`--shift-keys`). Еталон не змінюється.
 * @returns {{ ref: string, pools: string }} `ref` — шлях еталона в томі відносно /data
 */
export async function prepareDb({ level, seed }) {
  const ref = `perf/perf-${level}-${seed}.db`;
  const pools = join('perf', 'results', 'pools', `perf-${level}-${seed}.db.pools.json`);
  console.log(`том: ${VOLUME}, еталон: /data/${ref}`);
  const missing = inImage(VOLUME, ['test', '-f', `/data/${ref}`], { check: false }) !== 0;
  if (missing) {
    const r = Bun.spawnSync(
      [process.execPath, 'perf/seed.js', '--level', level, '--seed', seed, '--volume', VOLUME],
      { stdout: 'inherit', stderr: 'inherit' },
    );
    if (r.exitCode !== 0) throw new Error('засів не вдався');
  } else if (!Bun.file(pools).size) {
    // Еталон є, а копії пулів на хості немає (інший checkout).
    await Bun.write(pools, inImage(VOLUME, ['cat', `/data/${ref}.pools.json`], { capture: true }));
  }
  // Кожен прогін — з тієї самої еталонної БД (spec 4.3).
  inImage(VOLUME, [
    'sh',
    '-c',
    `rm -f /data/spendwise.db-journal && cp /data/${ref} /data/spendwise.db`,
  ]);
  // Ключі в межах TTL від годинника Docker, яким житиме й сервер (spec 4.3); лише копія.
  inImage(VOLUME, ['bun', 'perf/seed.js', '--shift-keys', '--db', '/data/spendwise.db']);
  return { ref, pools };
}

/**
 * Застосунок з IMAGE у мережі NETWORK (k6 звертається на `http://<name>:3000`); порт на хост —
 * лише для `/ready`. `args` — додаткові аргументи `docker run` (монтування, змінні).
 */
export async function startApp({ name, port, args = [] }) {
  removeApp(name);
  ensureNetwork();
  docker([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    NETWORK,
    '-p',
    `127.0.0.1:${port}:3000`,
    '-v',
    `${VOLUME}:/data`,
    ...args,
    IMAGE,
  ]);
  await waitReady(`http://127.0.0.1:${port}`);
}

/** Видаляє контейнер застосунку, якщо він є (зокрема після помилки). */
export function removeApp(name) {
  docker(['rm', '-f', name], { capture: true, check: false });
}
