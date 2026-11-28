// The app's usage logs (src/track.js), for product analysis:
//   node scripts/events.mjs [from] [to]              → usage report for everyone (default: the last 7 days)
//   node scripts/events.mjs [from] [to] --who נופר   → one person (part of the name or email)
//   node scripts/events.mjs ... --csv [--out dir]    → also writes events + sessions CSV for Tableau (default: ~/Downloads)
//   node scripts/events.mjs ... --json               → the flat events as JSON, instead of the report
//   --dev also counts events from local dev builds
// A session counts when it started in the range. Times are Israel time.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { session, listDocs, listInRange, openTrainee } from './lib.mjs';
import { todayKey, addDays, fromKey } from '../src/dates.js';
import { flatten, sessionsOf, report, toCsv, EVENT_COLUMNS, SESSION_COLUMNS } from './usage.mjs';

process.env.TZ ||= 'Asia/Jerusalem'; // before any date is worked out

const args = process.argv.slice(2);
const valueOf = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const who = valueOf('--who');
const outDir = valueOf('--out') || path.join(homedir(), 'Downloads');
const [from0, to0] = args.filter((a, i) => !a.startsWith('--') && !['--who', '--out'].includes(args[i - 1]));
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d);
const fail = msg => { console.error(`✗ ${msg}`); process.exit(1); };

const today = todayKey();
const to = to0 || today;
const from = from0 || addDays(to, -6);
if (!isDate(from) || !isDate(to) || from > to) fail(`bad range "${from}" → "${to}" (use YYYY-MM-DD)`);

// One person, or everyone the signed-in admin can read.
const { s, trainees, targets } = who
  ? await openTrainee(who).then(r => ({ ...r, targets: [r.trainee] })).catch(err => fail(err.message))
  : await session().then(async s => {
    const all = await listDocs(s, 'trainees');
    return { s, trainees: all, targets: all };
  }).catch(err => fail(err.message));

const fromMs = fromKey(from).getTime();
const toMs = fromKey(addDays(to, 1)).getTime() - 1;
const docs = [];
for (const t of targets) {
  try {
    const sessions = await listInRange(s, `trainees/${t.id}`, 'events', 'startedAt', fromMs, toMs);
    for (const sessionDoc of sessions) docs.push({ trainee: { id: t.id, name: t.name || t.email }, session: sessionDoc });
  } catch (err) {
    console.warn(`! ${t.name}: ${err.message}`);
  }
}

const names = Object.fromEntries(trainees.map(t => [t.id, t.name || t.email]));
const rows = flatten(docs, { names, includeDev: args.includes('--dev') });

if (args.includes('--json')) {
  console.log(JSON.stringify(rows, null, 2));
  process.exit(0);
}

console.log(report(rows, { from, to }));

if (args.includes('--csv')) {
  const name = kind => path.join(outDir, `gymandmeal-${kind}-${from}_${to}.csv`);
  writeFileSync(name('events'), toCsv(rows, EVENT_COLUMNS));
  writeFileSync(name('sessions'), toCsv(sessionsOf(rows), SESSION_COLUMNS));
  console.log(`\n✓ ${name('events')} (${rows.length} events)\n✓ ${name('sessions')}`);
}
