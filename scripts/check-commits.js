// Перевірка Conventional Commits (ADR 012, «Коміти»): той самий скрипт у CI (job `commits`) і в hook `commit-msg`.
//   bun scripts/check-commits.js <base>..<head>   кожен не-merge коміт діапазону
//   bun scripts/check-commits.js <файл>           повідомлення з файла (hook)
// Перевіряється лише перший рядок; трейлери й тіло — ні. `fixup!`/`squash!` під шаблон не підпадають.
import { readFileSync } from 'node:fs';

const PATTERN =
  /^(feat|fix|docs|test|refactor|perf|build|ci|chore|style|revert)(\([^()\s]+\))?!?: \S/;
// Стандартне повідомлення `git revert`: у лапках — перший рядок коміту, що вже пройшов перевірку.
const REVERT = /^Revert ".+"$/;

const valid = (subject) => PATTERN.test(subject) || REVERT.test(subject);

/** @returns {{ hash: string, subject: string }[]} */
function commitsIn(range) {
  const result = Bun.spawnSync(['git', 'log', '--no-merges', '--format=%H%x00%B%x1e', range]);
  if (result.exitCode !== 0) {
    console.error(result.stderr.toString());
    process.exit(2);
  }
  return result.stdout
    .toString()
    .split('\x1e')
    .filter((record) => record.trim())
    .map((record) => {
      const [hash, body] = record.replace(/^\n/, '').split('\0');
      return { hash, subject: body.split('\n')[0] };
    });
}

/** Перший рядок файла повідомлення; рядки-коментарі git (`#`) і порожні на початку пропускаються. */
function messageIn(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  return { hash: '(commit-msg)', subject: lines.find((l) => l.trim() && !l.startsWith('#')) ?? '' };
}

const arg = process.argv[2];
if (!arg) {
  console.error('Використання: bun scripts/check-commits.js <base>..<head> | <файл повідомлення>');
  process.exit(2);
}
const commits = arg.includes('..') ? commitsIn(arg) : [messageIn(arg)];
const bad = commits.filter((c) => !valid(c.subject));
for (const { hash, subject } of bad) console.log(`${hash} ${subject}`);
if (bad.length > 0) {
  console.error(
    `Не за Conventional Commits: ${bad.length}. Формат: <type>(<scope>)?: <опис>, ` +
      'типи feat|fix|docs|test|refactor|perf|build|ci|chore|style|revert (ADR 012).',
  );
  process.exit(1);
}
console.log(`Conventional Commits: перевірено ${commits.length}, усі відповідають.`);
