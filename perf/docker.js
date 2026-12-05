// Docker для локальних команд perf/ (ADR 015): той самий образ, БД в іменованому томі (spec 6).
// Послідовності docker — тут через Bun.spawn, а не рядком у package.json (PowerShell і sh).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const IMAGE = process.env.IMAGE || 'ghcr.io/respekttt/spendwise:main';
export const VOLUME = 'spendwise-perf';
/** Спільна мережа застосунку й k6 локально (ADR 015, «Де працює k6»); між прогонами не видаляється. */
export const NETWORK = 'spendwise-perf-net';
/** Та сама версія, що нативний k6 для staging (perf/README.md, «Що встановити»). */
export const K6_IMAGE = 'grafana/k6:2.4.0';
export const perfDir = resolve(fileURLToPath(new URL('.', import.meta.url)));
export const resultsDir = join(perfDir, 'results');

/** docker з аргументами; ненульовий код — помилка. `capture` — повернути stdout. */
export function docker(args, { capture = false, check = true } = {}) {
  const r = Bun.spawnSync(['docker', ...args], {
    stdout: capture ? 'pipe' : 'inherit',
    stderr: 'inherit',
  });
  if (check && r.exitCode !== 0) throw new Error(`docker ${args.join(' ')}: код ${r.exitCode}`);
  return capture ? r.stdout.toString() : r.exitCode;
}

/**
 * Одноразовий контейнер з IMAGE: том → /data, perf/ → /app/perf (лише читання; імпорти ../server/
 * беруться з образу), perf/results/ → /app/perf/results для запису результатів.
 */
export function inImage(volume, args, options) {
  mkdirSync(resultsDir, { recursive: true });
  return docker(
    [
      'run',
      '--rm',
      '-v',
      `${volume}:/data`,
      '--mount',
      `type=bind,src=${perfDir},dst=/app/perf,readonly`,
      '--mount',
      `type=bind,src=${resultsDir},dst=/app/perf/results`,
      IMAGE,
      ...args,
    ],
    options,
  );
}

/** Створює NETWORK, якщо її немає. */
export function ensureNetwork() {
  const r = Bun.spawnSync(['docker', 'network', 'create', NETWORK], { stderr: 'pipe' });
  const err = r.stderr.toString();
  if (r.exitCode !== 0 && !err.includes('already exists')) {
    throw new Error(`docker network create ${NETWORK}: ${err.trim()}`);
  }
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/**
 * Потоковий `docker stats` (spec 5.1, критерій 6) у `file`: рядки контейнерів `names` з міткою
 * часу UTC. Не `--no-stream` у циклі: кожен такий виклик сам триває 1–2 с (два заміри CPU).
 * Без імен контейнерів: k6 стартує пізніше, а потік без аргументів підхоплює нові контейнери.
 * @returns функція зупинки; дописує файл
 */
export function startStats(file, names) {
  const proc = Bun.spawn(['docker', 'stats', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const out = Bun.file(file).writer();
  const done = (async () => {
    const decoder = new TextDecoder();
    let rest = '';
    for await (const chunk of proc.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop();
      const at = new Date().toISOString();
      for (const raw of lines) {
        const line = raw.replace(ANSI, '').trim();
        if (names.some((n) => line.startsWith(`${n} `))) out.write(`${at} ${line}\n`);
      }
    }
    await out.end();
  })();
  return async () => {
    proc.kill();
    await done;
  };
}

/** Образ, його digest і GIT_SHA — для звіту. */
export function describeImage() {
  const format = '{{index .RepoDigests 0}} {{range .Config.Env}}{{println .}}{{end}}';
  const out = docker(['image', 'inspect', IMAGE, '--format', format], { capture: true });
  const sha = out.match(/GIT_SHA=(\S+)/)?.[1] ?? 'невідомо';
  return `${IMAGE} (${out.split(/\s/)[0]}, GIT_SHA=${sha})`;
}

/** Чекає 200 від `/ready` до `seconds` с. */
export async function waitReady(url, seconds = 20) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    try {
      if ((await fetch(`${url}/ready`)).status === 200) return;
    } catch {
      // ще не слухає
    }
    await Bun.sleep(250);
  }
  throw new Error(`${url}/ready не відповів 200 за ${seconds} с`);
}

/**
 * Чекає, поки `/ready` відповість 200 швидше за `fastMs`, до `seconds` с: сервер розібрав чергу.
 * @returns мс від виклику до такої відповіді або `null`, якщо не дочекалися
 */
export async function waitResponsive(url, { seconds = 120, fastMs = 1000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    const t = Date.now();
    try {
      const res = await fetch(`${url}/ready`, { signal: AbortSignal.timeout(fastMs) });
      if (res.status === 200 && Date.now() - t < fastMs) return Date.now() - started;
    } catch {
      // тайм-аут або ще не слухає
    }
    await Bun.sleep(250);
  }
  return null;
}
