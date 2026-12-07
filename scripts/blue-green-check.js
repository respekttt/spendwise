// Перевірка сценарію 5 spec ci-cd (деплой під навантаженням) з машини поза VM:
//   bun scripts/blue-green-check.js --url http://74.152.54.45 --seconds 120
// - GET /version кожні 200 мс (послідовно, за розкладом): коди й кожна зміна тіла з часом;
// - паралельно POST /expenses раз на секунду в «Інше» з унікальним Idempotency-Key;
//   503 повторюється з тим самим ключем і тілом після Retry-After;
// - наприкінці GET /expenses сторінками по 200 до кінця списку: кожна витрата прогону рівно один раз.
// Код виходу 0 лише коли все за сценарієм 5, зокрема SHA змінився рівно один раз.
// Витрати пишуться в БД staging; description = "<позначка прогону> #<n>" дає їх знайти.
// Імпортує лише node:* — скрипт не залежить від server/.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

const GET_EVERY_MS = 200;
const POST_EVERY_MS = 1000;
const TIMEOUT_MS = 5000;
const MAX_POST_ATTEMPTS = 10;
// Максимальний limit GET /expenses (контракт API, «Вхідні поля»).
const PAGE_LIMIT = 200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const kyivToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());

async function request(url, init = {}) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: res.status, headers: res.headers, body: await res.text() };
  } catch (error) {
    return { status: 'error', headers: new Headers(), body: String(error?.message ?? error) };
  }
}

const count = (map, key) => map.set(String(key), (map.get(String(key)) ?? 0) + 1);

async function pollVersion(base, until, report) {
  let last = null;
  let next = Date.now();
  let previousStart = null;
  while (Date.now() < until) {
    const start = Date.now();
    if (previousStart !== null) report.maxGapMs = Math.max(report.maxGapMs, start - previousStart);
    previousStart = start;
    const res = await request(`${base}/version`);
    count(report.codes, res.status);
    if (res.status === 200 && res.body !== last) {
      report.changes.push({ at: new Date().toISOString(), sha: res.body });
      last = res.body;
    }
    next += GET_EVERY_MS;
    await sleep(Math.max(0, next - Date.now()));
  }
}

async function postOne(base, body, report) {
  const key = randomUUID();
  for (let attempt = 1; attempt <= MAX_POST_ATTEMPTS; attempt++) {
    const res = await request(`${base}/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });
    count(report.codes, res.status);
    if (res.status === 201) return;
    if (res.status !== 503 && res.status !== 'error') {
      report.unexpected.push(`${body.description}: ${res.status} ${res.body}`);
      return;
    }
    // 503 — Retry-After (контракт: секунди); мережева помилка — так само, той самий ключ.
    await sleep(1000 * (Number(res.headers.get('retry-after')) || 1));
  }
  report.unexpected.push(`${body.description}: не вдалося за ${MAX_POST_ATTEMPTS} спроб`);
}

async function postExpenses(base, until, categoryId, marker, report) {
  const pending = [];
  for (let n = 1; Date.now() < until; n++) {
    const body = {
      amount: 1,
      category_id: categoryId,
      description: `${marker} #${n}`,
      spent_at: kyivToday(),
    };
    report.sent.push(body.description);
    pending.push(postOne(base, body, report));
    await sleep(POST_EVERY_MS);
  }
  await Promise.all(pending);
}

/** Увесь список: сторінки за курсором останнього елемента, доки сторінка не коротша за ліміт. */
async function listAll(base) {
  const all = [];
  let cursor = '';
  for (;;) {
    const res = await request(`${base}/expenses?limit=${PAGE_LIMIT}${cursor}`);
    if (res.status !== 200) throw new Error(`GET /expenses → ${res.status}`);
    const page = JSON.parse(res.body);
    all.push(...page);
    if (page.length < PAGE_LIMIT) return all;
    const last = page.at(-1);
    cursor = `&before_date=${last.spent_at}&before_id=${last.id}`;
  }
}

/**
 * @param {{ url: string, seconds: number }} options
 * @returns {Promise<object>} звіт; `ok` — усі умови сценарію 5
 */
export async function runCheck({ url, seconds }) {
  const base = url.replace(/\/+$/, '');
  const marker = `blue-green-check ${new Date().toISOString()} ${randomUUID().slice(0, 8)}`;

  const categories = await request(`${base}/categories`);
  if (categories.status !== 200) throw new Error(`GET /categories → ${categories.status}`);
  const other = JSON.parse(categories.body).find((c) => c.is_default);
  if (!other) throw new Error('GET /categories: немає категорії за замовчуванням («Інше»)');

  const get = { codes: new Map(), changes: [], maxGapMs: 0 };
  const post = { codes: new Map(), sent: [], unexpected: [] };
  const until = Date.now() + seconds * 1000;
  await Promise.all([
    pollVersion(base, until, get),
    postExpenses(base, until, other.id, marker, post),
  ]);

  const stored = new Map();
  for (const e of await listAll(base)) {
    if (e.description.startsWith(`${marker} #`)) count(stored, e.description);
  }
  const notOnce = post.sent
    .map((d) => [d, stored.get(d) ?? 0])
    .filter(([, n]) => n !== 1)
    .concat([...stored.keys()].filter((d) => !post.sent.includes(d)).map((d) => [d, 'зайвий']));

  const shas = get.changes.map((c) => c.sha);
  const checks = {
    getOnly200: [...get.codes.keys()].every((code) => code === '200'),
    shaChangedOnce: shas.length === 2,
    shaNotReturned: new Set(shas).size === shas.length,
    postOnly201or503: [...post.codes.keys()].every((code) => code === '201' || code === '503'),
    postNoUnexpected: post.unexpected.length === 0,
    expensesExactlyOnce: notOnce.length === 0,
  };
  return {
    marker,
    get: { codes: Object.fromEntries(get.codes), changes: get.changes, maxGapMs: get.maxGapMs },
    post: {
      codes: Object.fromEntries(post.codes),
      sent: post.sent.length,
      unexpected: post.unexpected,
    },
    notOnce,
    checks,
    ok: Object.values(checks).every(Boolean),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { url: { type: 'string' }, seconds: { type: 'string' } },
  });
  const seconds = Number(values.seconds);
  if (!values.url || !Number.isInteger(seconds) || seconds <= 0) {
    console.error('Використання: bun scripts/blue-green-check.js --url <адреса> --seconds <N>');
    process.exit(2);
  }
  console.log(`старт ${new Date().toISOString()}: ${values.url}, ${seconds} с`);
  const report = await runCheck({ url: values.url, seconds });
  console.log(`позначка прогону: "${report.marker}"`);
  console.log(`GET /version за кодами: ${JSON.stringify(report.get.codes)}`);
  console.log(`найбільший інтервал між GET: ${report.get.maxGapMs} мс`);
  console.log('послідовність SHA:');
  for (const c of report.get.changes) console.log(`  ${c.at}  ${c.sha}`);
  console.log(
    `POST /expenses: надіслано ${report.post.sent}, відповіді за кодами (з повторами): ${JSON.stringify(report.post.codes)}`,
  );
  for (const u of report.post.unexpected) console.log(`  неочікувано: ${u}`);
  for (const [d, n] of report.notOnce)
    console.log(`  у GET /expenses не рівно один раз: ${d} → ${n}`);
  for (const [name, passed] of Object.entries(report.checks)) {
    console.log(`${passed ? 'OK  ' : 'FAIL'} ${name}`);
  }
  console.log(report.ok ? 'сценарій 5: виконано' : 'сценарій 5: НЕ виконано');
  process.exit(report.ok ? 0 : 1);
}
