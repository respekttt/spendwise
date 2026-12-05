// Затримка сервера з логів (spec 5.1; ADR 015, «Затримка сервера»):
//   bun perf/server-latency.js --run <RUN> [--log <файл>] [--summary <summary.json>] [--warmup 30]
// За замовчуванням log — perf/results/<RUN>/server.log (вивід `docker logs`), summary — поруч.
// `request completed` не має URL: метод і URL беруться з `incoming request` того самого reqId
// (під навантаженням рядки різних запитів перемежовуються). Відбір — bpId з префіксом perf-<RUN>-.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  aggregate,
  firstTime,
  iso,
  readLines,
  readSummary,
  routeTemplate,
  table,
  WARMUP_S,
  windows,
} from './stats.js';

/**
 * @param {{ logPath: string, run: string, summary?: object | null, warmupS?: number }} options
 */
export async function serverLatency({ logPath, run, summary = null, warmupS = WARMUP_S }) {
  const prefix = `perf-${run}-`;
  // `incoming request` пишеться до хука, що ставить контекст, тож bpId у ньому немає:
  // відбір — за bpId рядка `request completed`, метод і URL — з incoming того самого reqId.
  const incoming = new Map();
  const records = [];
  let lines = 0;
  let nonJson = 0;
  let completed = 0;
  let unmatched = 0;
  for await (const line of readLines(logPath)) {
    if (!line.trim()) continue;
    lines++;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      nonJson++;
      continue;
    }
    if (record?.msg === 'incoming request') {
      incoming.set(record.reqId, `${record.req?.method} ${record.req?.url}`);
      continue;
    }
    if (record?.msg !== 'request completed') continue;
    const req = incoming.get(record.reqId);
    incoming.delete(record.reqId);
    if (typeof record.bpId !== 'string' || !record.bpId.startsWith(prefix)) continue;
    completed++;
    // Incoming міг лишитися до --since docker logs.
    if (!req) {
      unmatched++;
      continue;
    }
    const [method, url] = req.split(' ');
    records.push({
      route: routeTemplate(method, url),
      time: record.time,
      value: record.responseTime,
      status: record.res?.statusCode,
    });
  }
  const win = windows(summary, warmupS, firstTime(records));
  return {
    run,
    source: logPath,
    method: 'nearest-rank',
    warmup_s: warmupS,
    start: iso(win.start),
    lines,
    non_json: nonJson,
    completed,
    unmatched,
    ...aggregate(records, win),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      run: { type: 'string' },
      log: { type: 'string' },
      summary: { type: 'string' },
      warmup: { type: 'string', default: String(WARMUP_S) },
    },
  });
  if (!values.run) {
    console.error(
      'Використання: bun perf/server-latency.js --run <RUN> [--log <файл>] [--summary <файл>] [--warmup 30]',
    );
    process.exit(2);
  }
  const dir = join('perf', 'results', values.run);
  const logPath = values.log ?? join(dir, 'server.log');
  const result = await serverLatency({
    logPath,
    run: values.run,
    summary: readSummary(values.summary ?? join(dir, 'summary.json')),
    warmupS: Number(values.warmup),
  });
  const out = join(dir, 'server-latency.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(
    `${logPath}: рядків ${result.lines}, не JSON ${result.non_json}, запитів прогону ${result.completed}, без incoming ${result.unmatched}, у прогріві ${result.warmup_dropped}`,
  );
  console.log(table(`Сервер, responseTime, мс (${values.run})`, result.overall, result.routes));
  for (const s of result.stages)
    console.log(table(`Сходинка ${s.rate}/с: ${s.from} → ${s.to}`, s.overall, s.routes));
  console.log(`→ ${out}`);
}
