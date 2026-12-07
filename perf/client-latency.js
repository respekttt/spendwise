// Затримка клієнта з сирих точок k6 (spec 5.1; ADR 015, «Межа Н2»):
//   bun perf/client-latency.js --run <RUN> [--points <points.json>] [--summary <summary.json>] [--warmup 30]
// За замовчуванням points і summary — у perf/results/<RUN>/. Той самий метод перцентилів, прогрів і
// вікна сходинок, що й server-latency.js. Пропущені ітерації не мають тегу сходинки (ADR 015), тож
// частка пропущених і досягнута частота по сходинках рахуються за часом точок.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  aggregate,
  firstTime,
  iso,
  readLines,
  readSummary,
  table,
  WARMUP_S,
  windows,
} from './stats.js';

/** k6: код помилки тайм-ауту запиту. */
const TIMEOUT_CODE = '1050';

/** @param {{ pointsPath: string, run: string, summary?: object | null, warmupS?: number }} options */
export async function clientLatency({ pointsPath, run, summary = null, warmupS = WARMUP_S }) {
  const records = [];
  const iterations = [];
  const dropped = [];
  for await (const line of readLines(pointsPath)) {
    if (!line.includes('"type":"Point"')) continue;
    const { metric, data } = JSON.parse(line);
    const time = Date.parse(data.time);
    if (metric === 'iterations') iterations.push(time);
    else if (metric === 'dropped_iterations') dropped.push(time);
    // Лише запити навантаження: setup()/teardown() тегу route не мають.
    else if (data.tags?.route === undefined) continue;
    else if (metric === 'http_req_duration') {
      records.push({ route: data.tags.route, time, value: data.value });
    } else if (metric === 'http_req_failed') {
      records.push({
        route: data.tags.route,
        time,
        status: Number(data.tags.status),
        timeout: data.tags.error_code === TIMEOUT_CODE,
      });
    }
  }

  const win = windows(summary, warmupS, firstTime(records));
  // Без summary сходинок немає — одне вікно від кінця прогріву.
  const rateWindows = win.stages.length
    ? win.stages
    : [{ rate: null, from: win.warmupEnd, to: Number.POSITIVE_INFINITY, seconds: null }];
  const inWindow = (times, w) => times.filter((t) => t >= w.from && t < w.to).length;
  const throughput = rateWindows.map((w) => {
    const done = inWindow(iterations, w);
    const missed = inWindow(dropped, w);
    return {
      rate: w.rate,
      from: iso(w.from),
      to: iso(w.to),
      iterations: done,
      dropped_iterations: missed,
      dropped_share: done + missed ? missed / (done + missed) : null,
      achieved_rate: w.seconds ? done / w.seconds : null,
      achieved_share: w.seconds && w.rate ? done / w.seconds / w.rate : null,
    };
  });

  return {
    run,
    source: pointsPath,
    method: 'nearest-rank',
    warmup_s: warmupS,
    start: iso(win.start),
    iterations: iterations.length,
    dropped_iterations: dropped.length,
    throughput,
    ...aggregate(records, win),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      run: { type: 'string' },
      points: { type: 'string' },
      summary: { type: 'string' },
      warmup: { type: 'string', default: String(WARMUP_S) },
    },
  });
  if (!values.run) {
    console.error(
      'Використання: bun perf/client-latency.js --run <RUN> [--points <файл>] [--summary <файл>] [--warmup 30]',
    );
    process.exit(2);
  }
  const dir = join('perf', 'results', values.run);
  const pointsPath = values.points ?? join(dir, 'points.json');
  const result = await clientLatency({
    pointsPath,
    run: values.run,
    summary: readSummary(values.summary ?? join(dir, 'summary.json')),
    warmupS: Number(values.warmup),
  });
  const out = join(dir, 'client-latency.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(
    table(`Клієнт, http_req_duration, мс (${values.run})`, result.overall, result.routes),
  );
  for (const s of result.stages) {
    console.log(table(`Сходинка ${s.rate}/с: ${s.from} → ${s.to}`, s.overall, s.routes));
  }
  for (const t of result.throughput) {
    const share = t.achieved_share === null ? '—' : `${(t.achieved_share * 100).toFixed(1)} %`;
    console.log(
      `частота ${t.rate ?? '—'}/с: виконано ${t.iterations}, пропущено ${t.dropped_iterations}, досягнуто ${t.achieved_rate?.toFixed(1) ?? '—'}/с (${share})`,
    );
  }
  const pct = (v) => (v === null ? '—' : `${(v * 100).toFixed(2)} %`);
  console.log(
    `помилки ${pct(result.overall.error_share)}, тайм-аути ${pct(result.overall.timeout_share)}`,
  );
  console.log(`→ ${out}`);
}
