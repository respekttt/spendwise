import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ADR 012, «Коміти»; spec ci-cd, розд. 2.1, критерій 2: тимчасовий git-репозиторій з комітами різних форматів.

// beforeAll запускає десятки процесів git: на навантаженій машині це перевищувало типові 5 с
// bun:test; 20 с — як SPAWN_TIMEOUT_MS у tests/e2e/startup.test.js.
setDefaultTimeout(20_000);

const script = resolve(import.meta.dir, '../../scripts/check-commits.js');
let dir;
// Без змінних git (GIT_INDEX_FILE, GIT_DIR, …): у pre-commit hook часткового коміту
// GIT_INDEX_FILE вказує на тимчасовий індекс основного репозиторію, і git у тимчасовому
// репозиторії взяв би чужий індекс (так само, як у version.test.js).
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);

function git(...args) {
  const result = Bun.spawnSync(['git', ...args], { cwd: dir, env });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString().trim();
}

/** Коміт зі зміною файла, щоб його можна було відкотити `git revert`. */
function commit(message, file = 'a.txt') {
  writeFileSync(join(dir, file), `${message}\n${Math.random()}\n`);
  git('add', file);
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

const check = (arg) => {
  const result = Bun.spawnSync([process.execPath, script, arg], { cwd: dir, env });
  return { code: result.exitCode, out: result.stdout.toString() };
};

let base;
const bad = {};
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'spendwise-commits-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', join(dir, 'no-hooks'));
  base = commit('chore: initial');

  commit('feat(api): додано звіт');
  commit(
    'fix: виправлено суму\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: x',
  );
  commit('refactor!: breaking');
  const reverted = commit('docs(readme): опис');
  git('revert', '--no-edit', reverted);
  bad.plain = commit('оновив звіт');
  bad.fixup = commit('fixup! feat(api): додано звіт');
  bad.noSpace = commit('feat:без пробілу');
  bad.unknownType = commit('feature: щось');

  // Merge-коміт, як від «Update branch» на GitHub.
  git('checkout', '-q', '-b', 'side');
  commit('test: на гілці', 'b.txt');
  git('checkout', '-q', 'main');
  commit('ci: на main', 'c.txt');
  git('checkout', '-q', 'side');
  git('merge', '-q', '--no-ff', '-m', "Merge branch 'main' into side", 'main');
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  expect(existsSync(dir)).toBe(false);
});

describe('scripts/check-commits.js', () => {
  test('діапазон: невідповідні коміти — хеш і перший рядок, код 1; merge, revert, трейлери проходять', () => {
    const { code, out } = check(`${base}..HEAD`);
    expect(code).toBe(1);
    // stdout — лише невідповідні коміти; підсумок іде в stderr.
    expect(out.trim().split('\n').sort()).toEqual(
      [
        `${bad.plain} оновив звіт`,
        `${bad.fixup} fixup! feat(api): додано звіт`,
        `${bad.noSpace} feat:без пробілу`,
        `${bad.unknownType} feature: щось`,
      ].sort(),
    );
    expect(out).not.toContain('Merge branch');
    expect(out).not.toContain('Revert');
  });

  test('діапазон лише з валідних комітів і merge-коміту → код 0', () => {
    expect(check(`${bad.unknownType}..HEAD`).code).toBe(0);
  });

  test('файл повідомлення (hook commit-msg): перший рядок, коментарі git пропускаються, CRLF', () => {
    const msg = join(dir, 'MSG');
    writeFileSync(msg, '# коментар\r\nfeat: так\r\n\r\nCo-Authored-By: X <x@example.com>\r\n');
    expect(check(msg).code).toBe(0);
    writeFileSync(msg, 'squash! feat: так\n');
    expect(check(msg)).toEqual({ code: 1, out: '(commit-msg) squash! feat: так\n' });
  });
});
