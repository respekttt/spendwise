import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.js';
import { openDb } from '../../server/db/index.js';
import { MESSAGES } from '../../server/errors.js';
import { createMemoryStore } from '../../server/repositories/memory/index.js';
import { createTestApp, expectError, STORAGES } from '../helpers/index.js';

// Контракт API, `GET /ready`; spec ci-cd, 6.1, критерій 9; ADR 014.

const ready = (app) => app.inject({ method: 'GET', url: '/ready' });

function expectReady(res) {
  expect(res.statusCode).toBe(200);
  expect(res.headers['content-type']).toStartWith('text/plain');
  expect(res.body).toBe('ready');
}

function expectNotReady(res) {
  expectError(expect, res, 503);
  expect(res.headers['retry-after']).toBeUndefined();
}

describe('GET /ready', () => {
  for (const storage of STORAGES) {
    test(`${storage}: схема актуальна → 200 ready; рядків на info немає`, async () => {
      const { app, records } = createTestApp({ storage, level: 'info' });
      expectReady(await ready(app));
      expect(records.filter((r) => r.level >= 30)).toEqual([]);
      await app.close();
    });
  }

  test('версія схеми нижча за очікувану → 503', async () => {
    const { app, db } = createTestApp({ storage: 'sqlite' });
    db.run('DELETE FROM schema_migrations WHERE id = 2');
    expectNotReady(await ready(app));
    await app.close();
  });

  test('версія схеми вища за очікувану (старий колір після міграції нового) → 200', async () => {
    const { app, db } = createTestApp({ storage: 'sqlite' });
    db.run(
      `INSERT INTO schema_migrations VALUES (99, '0099-schema-next.sql', 'schema', '${'a'.repeat(64)}', '2026-12-01T00:00:00.000Z')`,
    );
    expectReady(await ready(app));
    await app.close();
  });

  test('немає schema_migrations (БД без міграцій) → 503', async () => {
    const { app, db } = createTestApp({ storage: 'sqlite' });
    db.run('DROP TABLE schema_migrations');
    expectNotReady(await ready(app));
    await app.close();
  });

  test('після SIGTERM (isShuttingDown) → 503, хоча схема готова', async () => {
    let shuttingDown = false;
    const app = createApp({ store: createMemoryStore(), isShuttingDown: () => shuttingDown });
    expectReady(await ready(app));
    shuttingDown = true;
    expectNotReady(await ready(app));
    await app.close();
  });

  // Справжній порт: inject під час close() Fastify відхиляє. Стан «закриття почалося, з'єднання живе»
  // без таймерів: /hold тримає keep-alive-з'єднання активним, /ready пайплайниться за ним тим самим
  // write і доходить до маршруту лише після того, як preClose підтвердив, що closing уже стоїть.
  test('після початку app.close() → 503 з тілом за контрактом, не тіло Fastify', async () => {
    let shuttingDown = false;
    const app = createApp({ store: createMemoryStore(), isShuttingDown: () => shuttingDown });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const closing = Promise.withResolvers();
    app.get('/hold', async () => {
      entered.resolve();
      await release.promise;
      return 'held';
    });
    app.addHook('preClose', (done) => {
      closing.resolve();
      done();
    });
    await app.listen({ port: 0, host: '127.0.0.1' });

    const socket = connect(app.server.address().port, '127.0.0.1');
    let raw = '';
    socket.setEncoding('utf8').on('data', (chunk) => {
      raw += chunk;
    });
    const socketClosed = new Promise((resolve) => socket.on('close', resolve));
    socket.write('GET /hold HTTP/1.1\r\nHost: t\r\n\r\nGET /ready HTTP/1.1\r\nHost: t\r\n\r\n');

    await entered.promise;
    shuttingDown = true; // як server/main.js: прапорець до app.close()
    const closed = app.close();
    await closing.promise;
    release.resolve();
    await socketClosed; // Connection: close на відповіді під час закриття
    await closed;

    const second = raw.slice(raw.indexOf('HTTP/1.1', 1));
    const [head, body] = second.split('\r\n\r\n');
    expect(head).toStartWith('HTTP/1.1 503');
    expect(head.toLowerCase()).toContain('content-type: application/json');
    expect(head.toLowerCase()).not.toContain('retry-after');
    expect(JSON.parse(body)).toEqual({ error: MESSAGES.notReady });
  });

  describe('SQLITE_BUSY', () => {
    let dir;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'spendwise-ready-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      expect(existsSync(dir)).toBe(false);
    });

    test('інше з’єднання тримає EXCLUSIVE → 503 без ретраїв, після звільнення → 200', async () => {
      const path = join(dir, 'busy.db');
      const db = openDb(path);
      const { app } = createTestApp({ storage: 'sqlite', db });
      const other = openDb(path);
      other.run('BEGIN EXCLUSIVE');
      expectNotReady(await ready(app));
      other.run('COMMIT');
      expectReady(await ready(app));
      other.close();
      await app.close();
      db.close(); // переданий db застосунок не закриває
    });
  });
});
