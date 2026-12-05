// The usage logs (trainees/{uid}/events, written by src/track.js) as flat
// rows, a report to read in chat, and CSV for Tableau. Pure functions:
// scripts/events.mjs reads the docs and calls these.
import { toKey, fromKey } from '../src/dates.js';

const pad = n => String(n).padStart(2, '0');

// Every change to the data (data.js, through trackWrite).
export const DATA_EVENTS = new Set([
  'workout_create', 'workout_edit', 'workout_delete',
  'plan_add', 'plan_done', 'plan_undone', 'plan_move', 'plan_remove',
  'workout_log', 'log_delete', 'log_edit', 'coach_note', 'coach_note_remove', 'coach_note_seen',
  'meal_add', 'meal_eaten', 'meal_eaten_other', 'meal_unmark', 'meal_edit', 'meal_delete', 'meals_copy',
  'meal_photo_add', 'meal_photo_replace', 'meal_photo_remove', 'after_message_closed',
]);
const ERROR_EVENTS = new Set(['js_error', 'promise_error', 'load_error', 'console_error', 'console_warn', 'write_failed', 'error_shown']);

export function platformOf(ua = '') {
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Macintosh|Mac OS X/.test(ua)) return 'mac';
  if (/Windows/.test(ua)) return 'windows';
  if (/Linux|CrOS/.test(ua)) return 'linux';
  return 'other';
}

// One row per event, oldest first, each sent event once (a resend is the same
// session and seq). docs: [{ trainee: { id, name }, session }], where session
// is an events doc with its id. names: uid → name, for the admin's events
// about someone else. Events from local dev builds are left out unless
// includeDev.
export function flatten(docs, { names = {}, includeDev = false } = {}) {
  const rows = [];
  const seen = new Set();
  for (const { trainee, session } of docs) {
    if (!includeDev && session.build === 'dev') continue;
    const platform = platformOf(session.ua);
    for (const e of session.events || []) {
      const key = `${session.id}:${e.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { seq, at, event, screen, trainee: about, ...props } = e;
      const d = new Date(at);
      rows.push({
        day: toKey(d),
        time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
        weekday: d.getDay(), // 0 = Sunday
        hour: d.getHours(),
        user: trainee.name,
        userId: trainee.id,
        event,
        screen,
        ...props,
        traineeName: about ? names[about] || about : '',
        traineeId: about || '',
        session: session.id,
        seq,
        at,
        device: session.device,
        platform,
        pwa: !!session.standalone,
        build: session.build,
      });
    }
  }
  return rows.sort((a, b) => a.at - b.at || a.session.localeCompare(b.session) || a.seq - b.seq);
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function groupBy(list, keyOf) {
  const map = new Map();
  for (const x of list) {
    const k = keyOf(x);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(x);
  }
  return map;
}

const countBy = (list, keyOf) => [...groupBy(list, keyOf)].map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]);
const sum = nums => nums.reduce((a, b) => a + (b || 0), 0);

function quantile(nums, q) {
  const sorted = nums.filter(n => typeof n === 'number').sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null;
}

const fmtMs = ms => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const fmtDur = ms => (ms == null ? '—' : ms < 60000 ? `${Math.round(ms / 1000)} s` : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`);
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');
const top = (pairs, n = 10) => pairs.slice(0, n).map(([k, v]) => `${k} ${v}`).join(' · ') || '—';
const quote = (pairs, n = 10) => pairs.slice(0, n).map(([k, v]) => `"${k}" ×${v}`).join(' · ') || '—';
const daysBetween = (fromDay, toDay) => Math.round((fromKey(toDay) - fromKey(fromDay)) / 86400000);

// "סימון סט 2 כבוצע" → "סימון סט # כבוצע", "מד מאמץ: 7" → "מד מאמץ": one
// line per button, whatever the set or the value ("תצוגה: אימונים" stays).
export const tapKey = label => String(label || '').replace(/:\s*[\d.,]+$/, '').replace(/\d+([.,]\d+)?/g, '#').trim() || '(no label)';

// Time in the foreground: each gap between two events of a session counts
// for the screen the first one was on, except time in the background (after
// app_hidden). An idle gap counts for 10 minutes at most.
const MAX_GAP_MS = 10 * 60 * 1000;

function foreground(list, onGap) {
  for (let i = 0; i < list.length - 1; i++) {
    if (list[i].event !== 'app_hidden') onGap(list[i], Math.min(list[i + 1].at - list[i].at, MAX_GAP_MS));
  }
}

const activeMs = list => {
  let ms = 0;
  foreground(list, (_, gap) => { ms += gap; });
  return ms;
};

// ─── Sessions ──────────────────────────────────────────────────────────────

export function sessionsOf(rows) {
  return [...groupBy(rows, r => r.session).values()].map(list => {
    const first = list[0];
    const last = list[list.length - 1];
    const open = list.find(r => r.event === 'app_open');
    const screens = [...new Set(list.map(r => r.screen).filter(s => s && s !== 'loading'))];
    return {
      day: first.day,
      start: first.time,
      end: last.time,
      user: first.user,
      minutes: Math.round((last.at - first.at) / 6000) / 10,
      activeMinutes: Math.round(activeMs(list) / 6000) / 10,
      events: list.length,
      taps: list.filter(r => r.event === 'tap').length,
      dataChanges: list.filter(r => DATA_EVENTS.has(r.event)).length,
      errors: list.filter(r => ERROR_EVENTS.has(r.event)).length,
      screens: screens.join(' > '),
      reason: open?.reason || '',
      online: open?.online ?? '',
      platform: first.platform,
      pwa: first.pwa,
      build: first.build,
      device: first.device,
      session: first.session,
      userId: first.userId,
    };
  });
}

// ─── Report ────────────────────────────────────────────────────────────────

export function report(rows, { from, to } = {}) {
  if (!rows.length) return `No usage events from ${from} to ${to}.`;
  const out = [];
  const line = (text = '') => out.push(text);
  const of = name => rows.filter(r => r.event === name);
  const n = name => of(name).length;
  const bySession = groupBy(rows, r => r.session);
  const people = groupBy(rows, r => r.userId);

  line(`# Usage · ${from} → ${to}`);
  line(`${people.size} people · ${bySession.size} sessions · ${rows.length} events · builds: ${top(countBy(rows, r => r.build), 5)}`);

  line('\n## People');
  for (const list of people.values()) {
    const sessions = [...groupBy(list, r => r.session).values()];
    const days = new Set(list.map(r => r.day));
    const active = sessions.map(activeMs);
    const devices = countBy(sessions.map(s => s[0]), r => `${r.platform} ${r.pwa ? 'PWA' : 'browser'}`);
    const last = list[list.length - 1];
    const forOthers = list.filter(r => r.traineeId);
    line(`${list[0].user}: ${days.size} active days · ${sessions.length} sessions (${(sessions.length / days.size).toFixed(1)} a day) · `
      + `${fmtDur(sum(active))} in the app, median session ${fmtDur(quantile(active, 0.5))} · ${top(devices, 4)} · last seen ${last.day} ${last.time.slice(0, 5)}`
      + (forOthers.length ? ` · acting for others: ${top(countBy(forOthers, r => r.traineeName), 5)}` : ''));
  }

  line('\n## Screens (time in the foreground · visits)');
  const time = new Map();
  for (const list of bySession.values()) foreground(list, (r, gap) => time.set(r.screen, (time.get(r.screen) || 0) + gap));
  const visits = new Map(countBy(of('screen'), r => r.screen));
  line([...time].sort((a, b) => b[1] - a[1]).map(([screen, ms]) => `${screen} ${fmtDur(ms)} · ${visits.get(screen) || 0}`).join(' | '));

  line('\n## Workouts');
  const starts = of('workout_start');
  const logs = of('workout_log');
  line(`started ${starts.length} (planned ${starts.filter(r => r.planned).length}) · saved ${logs.length} · thrown away ${n('workout_discard')} · resumed ${n('workout_resume')} · finish rate ${pct(logs.length, starts.length)}`);
  const minutes = quantile(logs.map(r => r.minutes), 0.5);
  line(`saved: median ${minutes == null ? '—' : `${minutes} min`} · median ${quantile(logs.map(r => r.sets), 0.5) ?? '—'} sets · effort median ${quantile(logs.map(r => r.effort), 0.5) ?? '—'} · `
    + `for a past day ${logs.filter(r => r.date && r.date < r.day).length} · with a note ${logs.filter(r => r.hasNote).length} · unplanned ${logs.filter(r => !r.planned).length}`);
  const missedToToday = of('plan_move').filter(r => r.date && r.date < r.day && r.to === r.day).length;
  line(`plan: added ${n('plan_add')} · moved ${n('plan_move')} (missed → today ${missedToToday}) · marked done without a workout ${n('plan_done')} · unmarked ${n('plan_undone')} · removed ${n('plan_remove')}`);
  const swaps = of('exercise_swap');
  line(`exercise swaps ${swaps.length}${swaps.length ? `: ${top(countBy(swaps, r => `${r.from || '(not in library)'} → ${r.to || '(not in library)'}`), 8)}` : ''}`);
  if (swaps.length) line(`swaps from a suggestion ${pct(swaps.filter(r => r.suggested).length, swaps.length)} (by place: ${top(countBy(swaps.filter(r => r.suggested), r => `#${r.suggested}`), 4)})`);
  const taps = of('tap');
  const tapped = prefix => taps.filter(r => String(r.label || '').startsWith(prefix)).length;
  line(`heavier weight suggested ${n('weight_up_shown')} · taken ${n('weight_up')} (${pct(n('weight_up'), n('weight_up_shown'))})`);
  line(`copy to the sets below ${tapped('↓ העתקה לסטים הבאים')} · animation opened ${tapped('▶ הדגמה')} · YouTube opened ${tapped('▶ סרטון')} · `
    + `progress by exercise ${visits.get('progress') || 0} · new records ${sum(of('new_records').map(r => r.count))}`);
  const edits = of('log_edit');
  line(`workouts fixed in History ${edits.length}${edits.length ? ` (${top(countBy(edits.flatMap(r => String(r.changed || '').split(',').filter(Boolean)), x => x), 6)})` : ''} · deleted ${n('log_delete')} · `
    + `library: created ${n('workout_create')} · edited ${n('workout_edit')} · deleted ${n('workout_delete')}`);

  line('\n## Meals');
  const adds = of('meal_add');
  const copies = of('meals_copy');
  line(`added ${adds.length} (as eaten ${adds.filter(r => r.eaten).length}, with a photo ${adds.filter(r => r.photo).length}, photo only ${adds.filter(r => r.photo && !r.hasText).length}) · `
    + `eaten ${n('meal_eaten')} · something else ${n('meal_eaten_other')} · unmarked ${n('meal_unmark')} · edited ${n('meal_edit')} · removed ${n('meal_delete')} · `
    + `copied to another day ${copies.length}× (${sum(copies.map(r => r.count))} meals)`);
  const checks = [...of('meal_eaten'), ...of('meal_eaten_other'), ...adds.filter(r => r.eaten)].filter(r => r.date);
  if (checks.length) {
    const lag = checks.map(r => daysBetween(r.date, r.day));
    line(`marked eaten: same day ${pct(lag.filter(d => d === 0).length, lag.length)} · next day ${pct(lag.filter(d => d === 1).length, lag.length)} · `
      + `later ${pct(lag.filter(d => d > 1).length, lag.length)} · ahead of the day ${pct(lag.filter(d => d < 0).length, lag.length)} (n=${lag.length})`);
  }
  const photos = [...of('meal_photo_add'), ...of('meal_photo_replace'), ...adds.filter(r => r.photo)];
  line(`photos: on new meals ${adds.filter(r => r.photo).length} · added ${n('meal_photo_add')} · replaced ${n('meal_photo_replace')} · removed ${n('meal_photo_remove')}`
    + (photos.some(r => r.kb) ? ` · median ${quantile(photos.map(r => r.kb), 0.5)} KB` : ''));

  const notes = of('coach_note');
  if (notes.length || n('coach_note_seen')) {
    line('\n## Coach notes');
    const delays = of('coach_note_seen').map(seen => {
      const note = notes.filter(x => x.logId === seen.logId && x.at <= seen.at).pop();
      return note ? seen.at - note.at : null;
    }).filter(ms => ms != null);
    line(`written ${notes.length} · removed ${n('coach_note_remove')} · seen ${n('coach_note_seen')}${delays.length ? ` · median ${fmtDur(quantile(delays, 0.5))} after the note` : ''}`);
  }

  line('\n## Taps by screen');
  for (const [screen, list] of [...groupBy(taps, r => r.screen)].sort((a, b) => b[1].length - a[1].length)) {
    line(`${screen} (${list.length}): ${top(countBy(list, r => tapKey(r.label)), 12)}`);
  }
  const changes = of('change');
  if (changes.length) line(`changes: ${top(countBy(changes, r => `${r.screen} · ${tapKey(r.label)}`), 8)}`);

  line('\n## Friction');
  line(`errors on screen: ${quote(countBy(of('error_shown'), r => r.text))}`);
  line(`notices: ${quote(countBy(of('notice_shown'), r => r.text), 8)}`);
  line(`failed saves: ${top(countBy(of('write_failed'), r => `${r.op} (${r.error})`), 8)}`);
  const slow = of('write_slow');
  line(`slow saves (5 s or more, a weak signal or offline): ${slow.length}${slow.length ? ` · median ${fmtMs(quantile(slow.map(r => r.ms), 0.5))} · ${top(countBy(slow, r => r.op), 6)}` : ''}`);
  line(`app errors: ${quote(countBy(rows.filter(r => r.event === 'js_error' || r.event === 'promise_error'), r => `${r.event}: ${r.message}${r.src ? ` @ ${r.src}` : ''}`), 6)}`);
  line(`console: ${quote(countBy(rows.filter(r => r.event.startsWith('console_')), r => `${r.event.slice(8)}: ${r.message}`), 8)}`);
  line(`failed loads: ${top(countBy(of('load_error'), r => `${r.tag} ${r.src}`), 6)}`);

  line('\n## Speed');
  const auth = of('auth_ready').filter(r => r.signedIn).map(r => r.ms);
  const ready = of('app_ready');
  line(`sign-in check (opened signed in): median ${fmtMs(quantile(auth, 0.5))} · p90 ${fmtMs(quantile(auth, 0.9))} · n=${auth.length}`);
  line(`first screen with data: median ${fmtMs(quantile(ready.map(r => r.ms), 0.5))} · p90 ${fmtMs(quantile(ready.map(r => r.ms), 0.9))} · `
    + `from the device's cache ${ready.filter(r => r.fromCache).length} of ${ready.length}`);
  for (const [platform, list] of groupBy(ready, r => `${r.platform} ${r.pwa ? 'PWA' : 'browser'}`)) {
    line(`  ${platform}: median ${fmtMs(quantile(list.map(r => r.ms), 0.5))} · p90 ${fmtMs(quantile(list.map(r => r.ms), 0.9))} · n=${list.length}`);
  }
  const opens = of('app_open');
  line(`opens: ${top(countBy(opens, r => r.reason), 5)} · offline at open ${opens.filter(r => r.online === false).length} · `
    + `went offline ${of('network').filter(r => !r.online).length}× · slow network at open ${opens.filter(r => r.net && r.net !== '4g').length}`);

  line('\n## Devices (sessions)');
  for (const [platform, sessions] of groupBy([...bySession.values()].map(s => s[0]), r => `${r.platform} ${r.pwa ? 'PWA' : 'browser'}`)) {
    line(`${platform}: ${sessions.length} (${top(countBy(sessions, r => r.user), 5)})`);
  }

  line('\nTime on a screen counts idle stretches up to 10 minutes; events from dev builds are left out (--dev adds them).');
  return out.join('\n');
}

// ─── CSV ───────────────────────────────────────────────────────────────────

// The first columns in this order, then every other one A→Z. UTF-8 with a
// BOM so Excel shows Hebrew. A text starting with = + - @ gets a leading
// space, so Excel and Sheets don't take it for a formula ("+ הוספת ארוחה").
export function toCsv(rows, first = []) {
  const all = new Set(rows.flatMap(r => Object.keys(r)));
  const columns = [...first.filter(k => all.has(k)), ...[...all].filter(k => !first.includes(k)).sort()];
  const cell = value => {
    if (value == null) return '';
    let text = String(value);
    if (typeof value === 'string' && /^[=+\-@]/.test(text)) text = ` ${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `﻿${[columns.join(','), ...rows.map(r => columns.map(k => cell(r[k])).join(','))].join('\r\n')}\r\n`;
}

export const EVENT_COLUMNS = [
  'day', 'time', 'user', 'event', 'screen', 'label', 'detail', 'text', 'message', 'date', 'to',
  'workoutId', 'planId', 'logId', 'mealId', 'slot', 'ms', 'minutes', 'traineeName',
  'weekday', 'hour', 'platform', 'pwa', 'build', 'device', 'session', 'seq', 'at', 'userId', 'traineeId',
];
export const SESSION_COLUMNS = [
  'day', 'start', 'end', 'user', 'minutes', 'activeMinutes', 'events', 'taps', 'dataChanges', 'errors', 'screens',
  'reason', 'online', 'platform', 'pwa', 'build', 'device', 'session', 'userId',
];
