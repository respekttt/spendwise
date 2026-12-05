// perf:lighthouse — Н6 (spec 3.2, критерій 9; ADR 015, «Lighthouse»):
//   bun perf/lighthouse.js --url <сторінка> [--runs 3]
// npx lighthouse@<точна версія>: mobile і --preset=desktop, по 3 прогони, JSON і HTML у
// perf/results/lighthouse/<час>/, потім медіана lighthouse-median.js для кожного режиму.
// Адреса — лише аргументом: у скриптах немає адрес VM.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { lighthouseMedian } from './lighthouse-median.js';

/** Без версії npx щоразу брав би найновішу, і прогони розійшлися б (ADR 015). */
export const LIGHTHOUSE = '13.7.0';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const { values } = parseArgs({
  options: { url: { type: 'string' }, runs: { type: 'string', default: '3' } },
});
if (!values.url) {
  console.error('Використання: bun perf/lighthouse.js --url <сторінка> [--runs 3]');
  process.exit(2);
}

const dir = join('perf', 'results', 'lighthouse', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(dir, { recursive: true });
console.log(`lighthouse@${LIGHTHOUSE}, ${values.url} → ${dir}`);
const result = {};
for (const mode of ['mobile', 'desktop']) {
  const reports = [];
  for (let i = 1; i <= Number(values.runs); i++) {
    const out = join(dir, `${mode}-${i}`);
    const run = Bun.spawnSync(
      [
        npx,
        '--yes',
        `lighthouse@${LIGHTHOUSE}`,
        values.url,
        '--output=json',
        '--output=html',
        `--output-path=${out}`,
        '--chrome-flags=--headless=new',
        '--quiet',
        ...(mode === 'desktop' ? ['--preset=desktop'] : []),
      ],
      { stdout: 'inherit', stderr: 'inherit' },
    );
    if (run.exitCode !== 0) {
      console.error(`${mode} #${i}: lighthouse завершився з кодом ${run.exitCode}`);
      process.exit(1);
    }
    reports.push(await Bun.file(`${out}.report.json`).json());
  }
  result[mode] = lighthouseMedian(reports);
}
writeFileSync(join(dir, 'median.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
