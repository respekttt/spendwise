// Docker для локальних команд perf/ (ADR 015): той самий образ, БД в іменованому томі (spec 6).
// Послідовності docker — тут через Bun.spawn, а не рядком у package.json (PowerShell і sh).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const IMAGE = process.env.IMAGE || 'ghcr.io/respekttt/spendwise:main';
export const VOLUME = 'spendwise-perf';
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
