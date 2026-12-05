// perf:local-load — локальний прогін однією командою, без профайлера (spec 6, критерій 1; ADR 015):
//   bun perf/local-load.js --scenario typical|peak|growth|routes|soak --level S|M|L|XL [--seed 42]
//     [--route "GET /expenses"] [--run <RUN>] [--port 3000] [--short] [--warmup 30, у --short 5]
// Кроки: local.js (еталон → копія spendwise.db → зсув ключів копії → застосунок у мережі
// spendwise-perf-net, /ready) → k6 у тій самій мережі (runLoad) → логи застосунку за проміжок
// прогону → server.log → server-latency.js → контейнер застосунку видаляється, зокрема після помилки.
import { parseArgs } from 'node:util';
import { describeImage, NETWORK } from './docker.js';
import { prepareDb, removeApp, startApp } from './local.js';
import { runLoad, warmupFor } from './run-load.js';

const NAME = 'spendwise-local';

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'typical' },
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
const run = values.run ?? `${values.scenario}-${values.level}`;

let status = 1;
try {
  warmupFor({ scenario: values.scenario, short: values.short, warmup }); // до контейнера й k6
  console.log(`образ: ${describeImage()}`);
  console.log(`мітка: ${run}`);
  const { pools } = await prepareDb(values);
  await startApp({ name: NAME, port: values.port });
  status = await runLoad({
    scenario: values.scenario,
    route: values.route,
    network: NETWORK,
    run,
    pools,
    short: values.short,
    warmup,
    container: NAME,
  });
  if (status !== 0) console.error(`k6 завершився з кодом ${status}`);
} catch (error) {
  console.error(error.message);
  status = 1;
} finally {
  removeApp(NAME);
}
process.exit(status);
