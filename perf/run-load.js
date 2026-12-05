// perf:load — прогін k6 (ADR 015, «Генератор»; spec 9, критерій 1):
//   bun perf/run-load.js --scenario typical|peak|growth|routes|soak --url <BASE_URL> --run <RUN>
//     --pools <файл .pools.json> [--route "GET /expenses"] [--short] [--warmup 30] [--container <ім'я>]
// --warmup за замовчуванням 30 с, у --short — 5 с; прогрів ≥ сценарію (peak — першої сходинки) — помилка до k6.
// k6 пише summary.json і сирі точки --out json=perf/results/<RUN>/points.json; потім client-latency.js.
// --container (лише локально): логи свого контейнера за проміжок прогону → server.log → server-latency.js.
// На staging логи знімаються вручну в сеансі SSH (perf/README.md): скрипт до VM не звертається.
// K6_IMAGE=grafana/k6:<версія> — k6 з офіційного образу Docker замість k6 на PATH; тоді
// --pools має лежати в репозиторії, а --url для локального сервера — http://host.docker.internal:3000.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { perfDir } from './docker.js';
import { stages } from './stages.js';
import { WARMUP_S } from './stats.js';

const repoRoot = resolve(perfDir, '..');

/** Прогрів у --short за замовчуванням, с: сценарій триває 20 с, сходинка peak — 5 с. */
export const SHORT_WARMUP_S = 5;

/**
 * Прогрів, с: явний `warmup` або 30 (spec 5.1), у `short` — 5. Не коротший за сценарій
 * (для peak — за першу сходинку) — помилка: усі запити потрапили б у прогрів.
 */
export function warmupFor({ scenario, short, warmup }) {
  const seconds = warmup ?? (short ? SHORT_WARMUP_S : WARMUP_S);
  if (!(seconds >= 0)) throw new Error(`--warmup: очікується число секунд ≥ 0, отримано ${warmup}`);
  const first = stages(scenario, short)[0].duration_s;
  if (seconds >= first) {
    const what = scenario === 'peak' ? 'першої сходинки' : 'сценарію';
    throw new Error(
      `прогрів ${seconds} с ≥ тривалості ${what} ${scenario}${short ? ' --short' : ''} (${first} с): таблиці затримки були б порожні; задайте --warmup менше ${first}`,
    );
  }
  return seconds;
}

/** @returns {Promise<number>} код виходу k6 */
export async function runLoad({ scenario, url, run, pools, route, short, container, ...given }) {
  const warmup = warmupFor({ scenario, short, warmup: given.warmup }); // до k6
  const dir = join('perf', 'results', run);
  mkdirSync(dir, { recursive: true });
  const k6Image = process.env.K6_IMAGE;
  // k6 відкриває файли відносно скрипта, тож шлях пулів — абсолютний (у контейнері — під /w).
  const poolsPath = k6Image
    ? `/w/${relative(repoRoot, resolve(pools)).replaceAll('\\', '/')}`
    : resolve(pools);
  const env = { SCENARIO: scenario, BASE_URL: url, RUN: run, POOLS: poolsPath, ROUTE: route ?? '' };
  if (short) env.SHORT = '1';
  const k6Args = [
    'run',
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '--out',
    `json=${dir.replaceAll('\\', '/')}/points.json`,
    'perf/load.js',
  ];
  const command = k6Image
    ? [
        'docker',
        'run',
        '--rm',
        '--mount',
        `type=bind,src=${repoRoot},dst=/w`,
        '-w',
        '/w',
        k6Image,
        ...k6Args,
      ]
    : ['k6', ...k6Args];
  console.log(`k6: ${k6Image ?? 'k6 на PATH'}; сценарій ${scenario}, ${url}, мітка ${run}`);
  const k6 = Bun.spawn(command, { cwd: repoRoot, stdout: 'inherit', stderr: 'inherit' });
  const code = await k6.exited;

  const summaryPath = join(dir, 'summary.json');
  if (!existsSync(summaryPath)) {
    console.error(`${summaryPath} немає: k6 не дійшов до handleSummary`);
    return code || 1;
  }
  const bun = process.execPath;
  const analysis = ['--run', run, '--warmup', String(warmup)];
  Bun.spawnSync([bun, 'perf/client-latency.js', ...analysis], {
    cwd: repoRoot,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (container) {
    const { start, end } = JSON.parse(readFileSync(summaryPath, 'utf8'));
    // +1 с: запити, що завершились у мить handleSummary.
    const until = new Date(Date.parse(end) + 1000).toISOString();
    const r = Bun.spawnSync(['docker', 'logs', '--since', start, '--until', until, container]);
    if (r.exitCode !== 0) throw new Error(`docker logs ${container}: ${r.stderr.toString()}`);
    writeFileSync(join(dir, 'server.log'), Buffer.concat([r.stdout, r.stderr]));
    Bun.spawnSync([bun, 'perf/server-latency.js', ...analysis], {
      cwd: repoRoot,
      stdout: 'inherit',
      stderr: 'inherit',
    });
  }
  return code;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      scenario: { type: 'string' },
      url: { type: 'string' },
      run: { type: 'string' },
      pools: { type: 'string' },
      route: { type: 'string' },
      short: { type: 'boolean', default: false },
      warmup: { type: 'string' },
      container: { type: 'string' },
    },
  });
  if (!values.scenario || !values.url || !values.run || !values.pools) {
    console.error(
      'Використання: bun perf/run-load.js --scenario <…> --url <BASE_URL> --run <RUN> --pools <файл> [--route "<маршрут>"] [--short] [--warmup 30] [--container <ім\'я>]',
    );
    process.exit(2);
  }
  if (!existsSync(values.pools)) {
    console.error(`${values.pools} немає: пули пише засів (perf/README.md)`);
    process.exit(2);
  }
  const warmup = values.warmup === undefined ? undefined : Number(values.warmup);
  try {
    process.exit(await runLoad({ ...values, warmup }));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
