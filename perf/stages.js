// Тривалості сценаріїв (specs/performance.md, розд. 3.2) — одне місце для load.js (k6) і run-load.js
// (перевірка прогріву). Без API Bun і Node: модуль імпортує k6.

/** Сходинки Н2, запитів/с. */
export const PEAK_RATES = [10, 25, 50, 100, 200, 400];

/** Тривалість сходинки Н2 і сталих сценаріїв, с; `short` — скорочені для перевірки інструмента. */
export function durations(short) {
  return {
    STEP_S: short ? 5 : 60,
    CONSTANT: {
      typical: { rate: 10, seconds: short ? 20 : 300 },
      growth: { rate: 10, seconds: short ? 20 : 180 },
      routes: { rate: 20, seconds: short ? 20 : 120 },
      soak: { rate: 10, seconds: short ? 20 : 1200 },
    },
  };
}

/** Сходинки прогону: `{ rate, start_s, duration_s }`; для сталих сценаріїв — одна. */
export function stages(scenario, short) {
  const { STEP_S, CONSTANT } = durations(short);
  if (scenario === 'peak') {
    return PEAK_RATES.map((rate, i) => ({ rate, start_s: i * STEP_S, duration_s: STEP_S }));
  }
  if (!CONSTANT[scenario]) {
    throw new Error(`SCENARIO: очікується typical|peak|growth|routes|soak, отримано ${scenario}`);
  }
  return [{ rate: CONSTANT[scenario].rate, start_s: 0, duration_s: CONSTANT[scenario].seconds }];
}
