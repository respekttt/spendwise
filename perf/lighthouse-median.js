// Медіана прогонів Lighthouse одного режиму (spec 3.2, Н6; критерій 9):
//   bun perf/lighthouse-median.js <звіт.json> <звіт.json> <звіт.json>
// Performance score, LCP, TBT, CLS — медіана nearest-rank (для 3 прогонів — середній);
// версія Lighthouse, режим і браузер — з самих звітів, вони мають збігатися.
import { readFileSync } from 'node:fs';
import { percentile } from './stats.js';

const median = (values) => percentile(Float64Array.from(values).sort(), 50);

/** @param {object[]} reports розібрані JSON-звіти Lighthouse (LHR) */
export function lighthouseMedian(reports) {
  if (reports.length === 0) throw new Error('немає звітів');
  const one = (pick, what) => {
    const values = [...new Set(reports.map(pick))];
    if (values.length !== 1) throw new Error(`${what} різняться у звітах: ${values.join(', ')}`);
    return values[0];
  };
  const audit = (r, id) => r.audits[id].numericValue;
  return {
    runs: reports.length,
    lighthouse: one((r) => r.lighthouseVersion, 'версії Lighthouse'),
    form_factor: one((r) => r.configSettings?.formFactor, 'режими'),
    user_agent: one((r) => r.environment?.hostUserAgent, 'браузери'),
    url: one((r) => r.finalDisplayedUrl ?? r.finalUrl ?? r.requestedUrl, 'адреси'),
    performance: median(reports.map((r) => r.categories.performance.score * 100)),
    lcp_ms: median(reports.map((r) => audit(r, 'largest-contentful-paint'))),
    tbt_ms: median(reports.map((r) => audit(r, 'total-blocking-time'))),
    cls: median(reports.map((r) => audit(r, 'cumulative-layout-shift'))),
  };
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Використання: bun perf/lighthouse-median.js <звіт.json>…');
    process.exit(2);
  }
  try {
    const result = lighthouseMedian(files.map((f) => JSON.parse(readFileSync(f, 'utf8'))));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
