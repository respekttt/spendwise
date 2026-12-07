// perf:profile — CPU-профіль і аналіз запитів БД локально (spec 6, 6.1, 7; ADR 015, «Профіль CPU»):
//   bun perf/profile.js --level M --seed 42 --route "GET /expenses" [--run <RUN>] [--port 3000] [--short] [--warmup 30, у --short 5]
// IMAGE (за замовчуванням ghcr.io/respekttt/spendwise:main) друкується на старті. Кроки:
// local.js (еталон → копія spendwise.db → зсув ключів копії) → застосунок у мережі spendwise-perf-net
// з BUN_OPTIONS="--cpu-prof --cpu-prof-md --cpu-prof-dir=/profiles" і каталогом профілів з хоста →
// Н4 (routes) для ROUTE, k6 у тій самій мережі → /ready швидше за 1 с (до 120 с) → docker stop -t 120
// (SIGTERM; Bun пише профіль на виході; код виходу ≠ 0 — профіль недійсний) → логи →
// server-latency.js → db-analysis.js (на копії еталона) в тому самому образі.
import { chmodSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { describeImage, docker, inImage, NETWORK, VOLUME, waitResponsive } from './docker.js';
import { prepareDb, removeApp, startApp } from './local.js';
import { runLoad, warmupFor } from './run-load.js';

const NAME = 'spendwise-profile';
const DRAIN_S = 120; // і очікування /ready, і docker stop -t
const FAST_MS = 1000;

const { values } = parseArgs({
  options: {
    level: { type: 'string', default: 'M' },
    seed: { type: 'string', default: '42' },
    route: { type: 'string', default: 'GET /expenses' },
    run: { type: 'string' },
    port: { type: 'string', default: '3000' },
    short: { type: 'boolean', default: false },
    warmup: { type: 'string' },
  },
});
const warmup = values.warmup === undefined ? undefined : Number(values.warmup);
const slug = values.route.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
const run = values.run ?? `profile-${values.level}-${slug}`;
const dir = resolve('perf', 'results', run);
const profiles = join(dir, 'profiles');

let status = 1;
try {
  warmupFor({ scenario: 'routes', short: values.short, warmup }); // до контейнера й k6
  console.log(`образ: ${describeImage()}`);
  console.log(`мітка: ${run}`);
  const { ref, pools } = await prepareDb(values);

  mkdirSync(profiles, { recursive: true });
  chmodSync(profiles, 0o777); // процес у контейнері — UID 1000
  await startApp({
    name: NAME,
    port: values.port,
    args: [
      '--mount',
      `type=bind,src=${profiles},dst=/profiles`,
      '-e',
      'BUN_OPTIONS=--cpu-prof --cpu-prof-md --cpu-prof-dir=/profiles',
    ],
  });

  const code = await runLoad({
    scenario: 'routes',
    route: values.route,
    network: NETWORK,
    run,
    pools,
    short: values.short,
    warmup,
    container: NAME,
  });
  if (code !== 0) console.error(`k6 завершився з кодом ${code}`);

  // Під важким маршрутом сервер ще розбирає чергу: зупинка лише коли /ready знову швидкий,
  // інакше 10 с docker stop не вистачало і процес отримував SIGKILL (код 137) без профілю.
  const drained = await waitResponsive(`http://127.0.0.1:${values.port}`);
  if (drained === null) {
    console.warn(
      `попередження: /ready не відповів швидше за ${FAST_MS} мс за ${DRAIN_S} с; зупиняю`,
    );
  } else {
    console.log(`/ready швидше за ${FAST_MS} мс через ${(drained / 1000).toFixed(1)} с після k6`);
  }
  docker(['stop', '-t', String(DRAIN_S), NAME], { capture: true }); // SIGTERM, server/main.js: app.close() і exit(0)
  const exitCode = docker(['inspect', '-f', '{{.State.ExitCode}}', NAME], { capture: true }).trim();
  const files = readdirSync(profiles).map((f) => `${f} (${statSync(join(profiles, f)).size} байт)`);
  console.log(`контейнер зупинено, код виходу ${exitCode}; профілі в ${profiles}:`);
  for (const f of files) console.log(`  ${f}`);
  if (exitCode !== '0') throw new Error(`профіль недійсний: код ${exitCode}`);
  if (!files.some((f) => f.includes('.cpuprofile'))) {
    throw new Error(
      'профіль не записався після SIGTERM (ADR 015: запасний шлях — --inspect і DevTools)',
    );
  }

  inImage(VOLUME, ['bun', 'perf/db-analysis.js', '--db', `/data/${ref}`]);
  status = code;
} catch (error) {
  console.error(error.message);
} finally {
  removeApp(NAME);
}
process.exit(status);
