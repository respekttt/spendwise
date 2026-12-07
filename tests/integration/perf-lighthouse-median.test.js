import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lighthouseMedian } from '../../perf/lighthouse-median.js';

// perf/lighthouse-median.js (spec 3.2, Н6; критерій 9) на мінімальних звітах.

const dir = mkdtempSync(join(tmpdir(), 'spendwise-perf-lh-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

const report = ({ score, lcp, tbt, cls, version = '12.8.2' }) => ({
  lighthouseVersion: version,
  finalDisplayedUrl: 'https://example.test/',
  configSettings: { formFactor: 'mobile' },
  environment: { hostUserAgent: 'Mozilla/5.0 Chrome/131.0.0.0' },
  categories: { performance: { score } },
  audits: {
    'largest-contentful-paint': { numericValue: lcp },
    'total-blocking-time': { numericValue: tbt },
    'cumulative-layout-shift': { numericValue: cls },
  },
});

test('медіана кожної метрики окремо, версія й браузер зі звітів', () => {
  const reports = [
    report({ score: 0.91, lcp: 2100, tbt: 30, cls: 0.02 }),
    report({ score: 0.87, lcp: 1900, tbt: 90, cls: 0 }),
    report({ score: 0.95, lcp: 2500, tbt: 10, cls: 0.1 }),
  ];
  expect(lighthouseMedian(reports)).toEqual({
    runs: 3,
    lighthouse: '12.8.2',
    form_factor: 'mobile',
    user_agent: 'Mozilla/5.0 Chrome/131.0.0.0',
    url: 'https://example.test/',
    performance: 91,
    lcp_ms: 2100,
    tbt_ms: 30,
    cls: 0.02,
  });
});

test('звіти різних версій не змішуються; CLI читає файли', () => {
  expect(() =>
    lighthouseMedian([
      report({ score: 1, lcp: 1, tbt: 1, cls: 0 }),
      report({ score: 1, lcp: 1, tbt: 1, cls: 0, version: '12.0.0' }),
    ]),
  ).toThrow('версії Lighthouse');

  const files = [0.5, 0.7].map((score, i) => {
    const path = join(dir, `r${i}.json`);
    writeFileSync(path, JSON.stringify(report({ score, lcp: 1000, tbt: 0, cls: 0 })));
    return path;
  });
  const run = Bun.spawnSync(['bun', 'perf/lighthouse-median.js', ...files], {
    cwd: join(import.meta.dir, '../..'),
  });
  expect(run.exitCode).toBe(0);
  expect(JSON.parse(run.stdout.toString())).toMatchObject({ runs: 2, performance: 50 });
});
