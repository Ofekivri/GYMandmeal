// The connector's tools (PSY-127): Claude reads and writes the signed-in
// user's own training data. The admin (config/settings.adminEmail, the same
// source as the rules' isAdmin()) may also pass `trainee` to work on another
// trainee's data, as in the app's trainee switcher. Everyone else is limited
// to their own uid in the code, and the rules check every call anyway.
// Writes follow the app's own logic (data.js): finishing a workout writes the
// log and its plan item in one commit; plan items carry workoutName.
import { z } from 'zod';
import { listDocs, getDoc, listByDate, commit, newDocId, updateDoc } from './firestore.js';
import { addDays } from '../../src/dates.js';
import { pace, SWELLING_LABELS } from '../../src/painRun.js';
import { findExercise } from '../../src/exerciseLibrary.js';
import { isDemoId, cleanVideoLink } from '../../src/session.js';

const TZ = 'Asia/Jerusalem';
const norm = t => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
export const todayIL = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const weekStartOf = key => addDays(key, -new Date(`${key}T12:00:00Z`).getUTCDay()); // weeks start on Sunday
const MAX_RANGE_DAYS = 120;

class UserError extends Error {}
const ok = data => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 1) }] });
const fail = msg => ({ content: [{ type: 'text', text: msg }], isError: true });

const workoutView = w => ({
  id: w.id, name: w.name, kind: w.kind === 'activity' ? 'activity' : 'strength',
  ...(w.kind === 'activity' ? { durationMin: w.durationMin ?? null, tracksDistance: !!w.tracksDistance } : {}),
  tracksPain: !!w.tracksPain,
  ...(w.note ? { note: w.note } : {}),
  ...(w.kind === 'activity' ? {} : { exercises: (w.exercises || []).map(e => ({ name: e.name, sets: e.sets, reps: e.reps, weight: e.weight, ...(e.note ? { note: e.note } : {}) })) }),
});

const logView = l => ({
  id: l.id, date: l.date, workout: l.workoutName, kind: l.kind === 'activity' ? 'activity' : 'strength',
  effort: l.effort ?? null,
  minutes: l.durationMin ?? (l.startedAt && l.finishedAt ? Math.round((l.finishedAt - l.startedAt) / 60000) : null),
  ...(l.distanceKm != null ? { distanceKm: l.distanceKm, pacePerKm: pace(l.durationMin, l.distanceKm) } : {}),
  ...(l.tracksPain ? { painDuring: l.painDuring ?? null, painAfter: l.painAfter ?? null, swelling: l.swelling ?? null, swellingLabel: l.swelling != null ? SWELLING_LABELS[l.swelling] : 'not answered yet' } : {}),
  ...(l.note ? { note: l.note } : {}),
  ...(l.coachNote ? { coachNote: l.coachNote } : {}),
  ...((l.exercises || []).length ? { exercises: l.exercises.map(e => ({ name: e.name, sets: (e.sets || []).map(s => `${s.weight ?? '-'}x${s.reps ?? '-'}`).join(', ') })) } : {}),
});

async function findWorkout(s, root, name) {
  const workouts = await listDocs(s, `${root}/workouts`);
  const w = workouts.find(x => norm(x.name) === norm(name));
  if (!w) throw new UserError(`No workout named "${name}". Existing workouts: ${workouts.map(x => x.name).join(', ') || '(none)'}. Create it with save_workout first.`);
  return w;
}

// The email in the user's Firebase ID token. Not verified here: Firestore
// verifies the token on every call, and the rules decide what it may reach.
const tokenEmail = s => {
  try {
    return JSON.parse(Buffer.from(s.idToken.split('.')[1], 'base64url').toString()).email || '';
  } catch {
    return '';
  }
};

async function isAdmin(s) {
  if (s.admin === undefined) {
    const settings = await getDoc(s, 'config/settings');
    const email = tokenEmail(s);
    s.admin = !!(email && settings?.adminEmail === email);
  }
  return s.admin;
}

// Whose data a call works on: the user's own, or (admin only) the trainee
// named by `trainee` (name, email or id, loose match).
async function targetOf(s, trainee) {
  const q = norm(trainee);
  if (!q || q === 'me') return { uid: s.uid, root: `trainees/${s.uid}` };
  if (!(await isAdmin(s))) throw new UserError('Only the admin can work on another trainee\'s data. Leave out trainee.');
  const all = await listDocs(s, 'trainees');
  const exact = all.filter(t => t.id === trainee || norm(t.email) === q || norm(t.name) === q);
  const hits = exact.length ? exact : all.filter(t => norm(t.name).includes(q));
  if (hits.length !== 1) {
    const names = all.map(t => t.name || t.email || t.id).join(', ');
    throw new UserError(hits.length ? `"${trainee}" matches several trainees: ${hits.map(t => t.name || t.email).join(', ')}. Be more specific.` : `No trainee "${trainee}". Trainees: ${names}.`);
  }
  return { uid: hits[0].id, root: `trainees/${hits[0].id}`, name: hits[0].name || hits[0].email };
}

// ─── The tools ─────────────────────────────────────────────────────────────

export async function listTrainees(s) {
  if (!(await isAdmin(s))) throw new UserError('Only the admin can list trainees.');
  const all = await listDocs(s, 'trainees');
  return all.map(t => ({ id: t.id, name: t.name || '', email: t.email || '', me: t.id === s.uid }))
    .sort((a, b) => b.me - a.me || a.name.localeCompare(b.name, 'he'));
}

export async function getTraining(s, { from, to, trainee } = {}) {
  const today = todayIL();
  const start = from || weekStartOf(today);
  const end = to || addDays(start, 6);
  if (!isDate(start) || !isDate(end) || end < start) throw new UserError('from/to must be YYYY-MM-DD, with from ≤ to.');
  if (addDays(start, MAX_RANGE_DAYS) < end) throw new UserError(`At most ${MAX_RANGE_DAYS} days at a time.`);
  const { root, name } = await targetOf(s, trainee);
  const [workouts, plan, logs] = await Promise.all([
    listDocs(s, `${root}/workouts`),
    listByDate(s, root, 'plan', start, end),
    listByDate(s, root, 'logs', start, end),
  ]);
  return {
    ...(name ? { trainee: name } : {}),
    today, from: start, to: end, weekStartsOn: 'Sunday',
    workouts: workouts.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).map(workoutView),
    plan: plan.sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0)).map(p => ({
      id: p.id, date: p.date, workout: p.workoutName,
      status: p.doneAt ? 'done' : p.date < today ? 'missed' : 'planned', ...(p.logId ? { logId: p.logId } : {}),
    })),
    logs: logs.sort((a, b) => a.date.localeCompare(b.date) || (a.finishedAt || 0) - (b.finishedAt || 0)).map(logView),
  };
}

export async function logWorkout(s, a) {
  const today = todayIL();
  const date = a.date || today;
  if (!isDate(date)) throw new UserError('date must be YYYY-MM-DD.');
  if (date > today) throw new UserError(`Can't log a workout in the future (today is ${today}).`);
  const { root, name } = await targetOf(s, a.trainee);
  const w = await findWorkout(s, root, a.workout);
  const activity = w.kind === 'activity';
  const now = Date.now();

  const log = {
    kind: activity ? 'activity' : 'strength', workoutId: w.id, workoutName: w.name, date,
    startedAt: !activity && date === today && a.durationMin ? now - a.durationMin * 60000 : null,
    finishedAt: now, note: (a.note || '').trim(), effort: a.effort, loggedBy: s.uid, source: 'claude',
    exercises: [],
  };
  if (activity) {
    log.durationMin = a.durationMin ?? null;
    if (w.tracksDistance || a.distanceKm != null) Object.assign(log, { tracksDistance: true, distanceKm: a.distanceKm ?? null });
  } else {
    if (a.distanceKm != null) throw new UserError('Distance is only for activity workouts (a run).');
    const spelling = new Map((w.exercises || []).map(e => [norm(e.name), e.name]));
    log.exercises = (a.exercises || []).map(e => ({
      name: spelling.get(norm(e.name)) || e.name.trim().replace(/\s+/g, ' '),
      sets: e.sets.map(st => ({ weight: st.weight ?? null, reps: st.reps ?? null })),
    })).filter(e => e.sets.length);
    if (!log.exercises.length) throw new UserError(`"${w.name}" is a strength workout: give the exercises with their sets.`);
  }
  if (w.tracksPain || a.painDuring != null || a.painAfter != null) {
    Object.assign(log, { tracksPain: true, painDuring: a.painDuring ?? null, painAfter: a.painAfter ?? null, swelling: null });
  }

  // The plan item for this workout on that day, if one is waiting; otherwise
  // a new one, as when a workout is done without being planned.
  const sameDay = await listByDate(s, root, 'plan', date, date);
  const planned = sameDay.find(p => p.workoutId === w.id && !p.doneAt);
  const logId = newDocId();
  const planId = planned?.id || newDocId();
  Object.assign(log, { planId, unplanned: !planned });
  await commit(s, [
    { create: `${root}/logs/${logId}`, data: log },
    planned
      ? { update: `${root}/plan/${planId}`, data: { doneAt: now, logId } }
      : { create: `${root}/plan/${planId}`, data: { date, workoutId: w.id, workoutName: w.name, doneAt: now, logId, createdAt: now, createdBy: s.uid, source: 'claude' } },
  ]);
  return { saved: true, ...(name ? { trainee: name } : {}), logId, date, workout: w.name, planned: !!planned, ...(log.tracksPain ? { note: 'Next-day swelling can be set tomorrow with set_swelling.' } : {}) };
}

export async function addToPlan(s, { workout, date, trainee }) {
  if (!isDate(date)) throw new UserError('date must be YYYY-MM-DD.');
  const today = todayIL();
  if (date < addDays(today, -30) || date > addDays(today, 365)) throw new UserError('date must be within the last 30 days or the next year.');
  const { root, name } = await targetOf(s, trainee);
  const w = await findWorkout(s, root, workout);
  const sameDay = await listByDate(s, root, 'plan', date, date);
  const existing = sameDay.find(p => p.workoutId === w.id);
  if (existing) return { added: false, reason: `"${w.name}" is already on ${date}.`, planId: existing.id };
  const id = newDocId();
  const now = Date.now();
  await commit(s, [{ create: `${root}/plan/${id}`, data: { date, workoutId: w.id, workoutName: w.name, doneAt: null, logId: null, createdAt: now, createdBy: s.uid, source: 'claude' } }]);
  return { added: true, ...(name ? { trainee: name } : {}), planId: id, date, workout: w.name };
}

// Creates a library workout, or replaces the one with the same name, as the
// app's workout editor does (data.js saveWorkout). Exercise names that match
// the exercise library get its demo when shown, so nothing else is stored.
export async function saveWorkoutTool(s, a) {
  const name = (a.name || '').trim().replace(/\s+/g, ' ');
  if (!name) throw new UserError('name is required.');
  const activity = a.kind === 'activity';
  if (!activity && !(a.exercises || []).length) throw new UserError('A strength workout needs exercises.');
  if (activity && (a.exercises || []).length) throw new UserError('An activity workout has no exercises.');
  if (!activity && a.tracksDistance) throw new UserError('Distance is only for activity workouts.');
  const { root, name: traineeName } = await targetOf(s, a.trainee);
  const workouts = await listDocs(s, `${root}/workouts`);
  const found = workouts.find(w => norm(w.name) === norm(name));
  if (found && !a.replace) throw new UserError(`A workout named "${found.name}" already exists. Pass replace: true to overwrite it, or choose another name.`);
  const now = Date.now();
  const data = {
    name,
    kind: activity ? 'activity' : 'strength',
    durationMin: a.durationMin ?? null,
    note: (a.note || '').trim(),
    tracksDistance: activity && !!a.tracksDistance,
    tracksPain: !!a.tracksPain,
    exercises: activity ? [] : a.exercises.map(e => ({
      name: e.name.trim().replace(/\s+/g, ' '), sets: e.sets ?? null, reps: e.reps ?? null, weight: e.weight ?? null, note: (e.note || '').trim(),
      ...keptMedia(found?.exercises?.find(x => norm(x.name) === norm(e.name))),
    })),
    updatedAt: now,
    updatedBy: s.uid,
  };
  let id;
  if (found) {
    id = found.id;
    await updateDoc(s, `${root}/workouts/${id}`, data);
  } else {
    id = newDocId();
    await commit(s, [{ create: `${root}/workouts/${id}`, data: { ...data, createdAt: now, source: 'claude' } }]);
  }
  const noDemo = data.exercises.filter(e => !e.demo && !e.video && !findExercise(e.name)).map(e => e.name);
  return {
    saved: true, ...(traineeName ? { trainee: traineeName } : {}), workoutId: id, name, created: !found,
    ...(noDemo.length ? { withoutDemo: noDemo, hint: 'These names are not in the exercise library, so the app shows a YouTube search instead of an animation.' } : {}),
  };
}
// An exercise kept on a replaced workout keeps the demo or video stored on it.
const keptMedia = e => ({ demo: isDemoId(e?.demo) ? e.demo : '', video: cleanVideoLink(e?.video) || '' });

export async function setSwellingTool(s, { swelling, logId, date, trainee }) {
  const { root, name } = await targetOf(s, trainee);
  let log;
  if (logId) {
    const d = await getDoc(s, `${root}/logs/${logId}`);
    if (!d) throw new UserError(`No log ${logId}.`);
    log = { id: logId, ...d };
  } else {
    const day = date || addDays(todayIL(), -1);
    if (!isDate(day)) throw new UserError('date must be YYYY-MM-DD.');
    const logs = (await listByDate(s, root, 'logs', day, day)).filter(l => l.tracksPain).sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
    if (!logs.length) throw new UserError(`No workout with pain tracking on ${day}. Pass logId (see get_training).`);
    log = logs[0];
  }
  await updateDoc(s, `${root}/logs/${log.id}`, { swelling, swellingAt: Date.now(), tracksPain: true });
  return { saved: true, ...(name ? { trainee: name } : {}), logId: log.id, date: log.date, workout: log.workoutName, swelling, label: SWELLING_LABELS[swelling] };
}

// ─── Registration on an McpServer ──────────────────────────────────────────
const run = fn => async args => {
  try {
    return ok(await fn(args));
  } catch (err) {
    if (err instanceof UserError) return fail(err.message);
    console.error('[mcp] tool failed', err);
    return fail(`Failed: ${err.message}`);
  }
};

const painLevel = z.number().int().min(0).max(10);
const setSchema = z.object({ weight: z.number().nonnegative().nullable().optional().describe('kg; null or omitted for bodyweight'), reps: z.number().int().nonnegative().nullable().optional() });

const traineeArg = z.string().optional().describe('Admin only: another trainee\'s name (from list_trainees). Omit for the user\'s own data.');

export function registerTools(server, s) {
  server.registerTool('list_trainees', {
    title: 'List trainees',
    description: 'Admin only: every trainee in the app (name, email, id). Pass a name as `trainee` to the other tools to read or write that trainee\'s data.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, run(() => listTrainees(s)));

  server.registerTool('get_training', {
    title: 'Show plan and workouts',
    description: 'The user\'s workout library, plus the plan (planned / done / missed) and finished workouts (sets, effort, minutes, distance and pace, pain, next-day swelling) between two dates. Defaults to this week (Sunday to Saturday, Israel time). At most 120 days.',
    inputSchema: { from: z.string().optional().describe('YYYY-MM-DD'), to: z.string().optional().describe('YYYY-MM-DD'), trainee: traineeArg },
    annotations: { readOnlyHint: true },
  }, run(args => getTraining(s, args)));

  server.registerTool('log_workout', {
    title: 'Log a finished workout',
    description: 'Records a finished workout for the user, like finishing it in the app. The workout must exist in the library (by name). Strength workouts need exercises with sets (weight in kg × reps). Activity workouts (a run, Pilates) take minutes and, for a run, distance in km; pace is computed. Pain during and after is 0–10. Marks that day\'s planned item done, or adds an unplanned one.',
    inputSchema: {
      workout: z.string().describe('Workout name from the library'),
      date: z.string().optional().describe('YYYY-MM-DD, Israel time; default today; not in the future'),
      effort: z.number().int().min(1).max(10).describe('RPE 1–10'),
      durationMin: z.number().positive().optional(),
      distanceKm: z.number().positive().optional().describe('Activity workouts only'),
      painDuring: painLevel.optional(),
      painAfter: painLevel.optional(),
      note: z.string().max(1000).optional(),
      exercises: z.array(z.object({ name: z.string().min(1), sets: z.array(setSchema).min(1) })).optional().describe('Strength workouts only'),
      trainee: traineeArg,
    },
  }, run(args => logWorkout(s, args)));

  server.registerTool('save_workout', {
    title: 'Create a workout in the library',
    description: 'Creates a workout in the user\'s library, as the app\'s workout editor does, so it can then be put on the plan with add_to_plan. Strength workouts list exercises (sets × reps, optional target weight in kg and a short note such as rest time). Prefer common Hebrew exercise names (e.g. "גובלט סקוואט", "דדליפט רומני עם משקולות", "לחיצת רגליים", "כפיפת ברכיים בישיבה") so the app shows an animated demo; the result lists names it has no demo for. Activity workouts (a run, a class) have no exercises. Fails if the name exists, unless replace is true. Show the user the workout and get their OK before saving.',
    inputSchema: {
      name: z.string().min(1).max(80),
      kind: z.enum(['strength', 'activity']).optional().describe('default strength'),
      exercises: z.array(z.object({
        name: z.string().min(1).max(80),
        sets: z.number().int().min(1).max(20).optional(),
        reps: z.number().int().min(1).max(100).optional(),
        weight: z.number().nonnegative().optional().describe('target kg'),
        note: z.string().max(200).optional(),
      })).max(30).optional().describe('Strength workouts only'),
      durationMin: z.number().positive().optional(),
      tracksDistance: z.boolean().optional().describe('Activity only: ask for distance in km (a run)'),
      tracksPain: z.boolean().optional().describe('Ask for pain during/after (0–10) on finishing'),
      note: z.string().max(500).optional(),
      replace: z.boolean().optional().describe('Overwrite the existing workout with this name'),
      trainee: traineeArg,
    },
  }, run(args => saveWorkoutTool(s, args)));

  server.registerTool('add_to_plan', {
    title: 'Add a workout to the plan',
    description: 'Places a library workout on a date in the user\'s plan. Skipped if that workout is already on that date.',
    inputSchema: { workout: z.string().describe('Workout name from the library'), date: z.string().describe('YYYY-MM-DD'), trainee: traineeArg },
  }, run(args => addToPlan(s, args)));

  server.registerTool('set_swelling', {
    title: 'Set next-day swelling',
    description: 'Records next-day swelling (0 none, 1 light, 2 moderate, 3 strong) on a finished workout. Give logId, or a date to use that day\'s latest workout with pain tracking (default: yesterday, Israel time).',
    inputSchema: { swelling: z.number().int().min(0).max(3), logId: z.string().optional(), date: z.string().optional().describe('YYYY-MM-DD'), trainee: traineeArg },
  }, run(args => setSwellingTool(s, args)));
}

