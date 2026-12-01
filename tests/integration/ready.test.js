import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.js';
import { openDb } from '../../server/db/index.js';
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
