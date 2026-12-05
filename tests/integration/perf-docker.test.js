import { expect, test } from 'bun:test';
import { waitResponsive } from '../../perf/docker.js';

// perf/docker.js, waitResponsive: зупинка профілю — лише коли /ready знову швидкий (ADR 015).

test('чекає, поки /ready відповість швидше за поріг; не дочекався — null', async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch() {
      calls++;
      if (calls <= 2) await Bun.sleep(400); // черга ще не розібрана
      return new Response('ok');
    },
  });
  try {
    const url = `http://127.0.0.1:${server.port}`;
    const ms = await waitResponsive(url, { seconds: 5, fastMs: 200 });
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(ms).toBeGreaterThan(400);
    calls = 0;
    expect(await waitResponsive(url, { seconds: 0.3, fastMs: 200 })).toBeNull();
  } finally {
    server.stop(true);
  }
});
