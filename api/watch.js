// Apple Watch workouts from an iOS Shortcut (PSY-128). When a workout ends on
// the watch, Ofek's Shortcut posts its summary (type, start, end, minutes,
// distance, average heart rate, calories) here, and it's saved as a finished
// activity workout, like finishing one in the app.
// Like the connector (api/oauth.js), there's no admin key: the Shortcut's key
// is the user's own Firebase refresh token, sealed with MCP_TOKEN_KEY, so
// every write runs as the user under the existing rules, on their own data.
// Each key is a grant (trainees/{uid}/mcpGrants/{id}, client "Apple Watch"):
// deleting that doc turns the key off at once.
// Routes (vercel.json rewrites to ?route=):
//   POST /watch/key  key  from the key page (/oauth.html#watch), same-origin:
//                         { refreshToken } → { key }
//   POST /watch      log  from the Shortcut: Authorization: Bearer <key>,
//                         body: the workout JSON (below)
import { ORIGIN, allowedEmails, firebaseCfg } from './_lib/config.js';
import { seal, unseal } from './_lib/seal.js';
import { exchangeRefreshToken, lookupUser, AuthError, FirestoreError, getDoc, listDocs, listByDate, commit, newDocId } from './_lib/firestore.js';
import { createGrant, activateGrant, grantActive } from './_lib/grants.js';
import { todayIL } from './_lib/tools.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const norm = t => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();

// The watch's workout types (English, as the Shortcut sends them) in Hebrew.
// A library workout with that name is used when there is one.
const TYPE_NAMES = {
  running: 'ריצה', 'outdoor run': 'ריצה', 'indoor run': 'ריצה',
  walking: 'הליכה', 'outdoor walk': 'הליכה', 'indoor walk': 'הליכה',
  cycling: 'אופניים', 'outdoor cycle': 'אופניים', 'indoor cycle': 'אופניים',
  hiking: 'טיול רגלי', swimming: 'שחייה', 'pool swim': 'שחייה', 'open water swim': 'שחייה',
  elliptical: 'אליפטיקל', rowing: 'חתירה', 'stair stepper': 'מדרגות', yoga: 'יוגה', pilates: 'פילאטיס',
  hiit: 'HIIT', 'high intensity interval training': 'HIIT', dance: 'ריקוד',
  'functional strength training': 'אימון כוח', 'traditional strength training': 'אימון כוח', 'strength training': 'אימון כוח',
  'core training': 'אימון בטן', cooldown: 'שחרור', 'mixed cardio': 'קרדיו', other: 'אימון',
};
export const typeName = type => TYPE_NAMES[norm(type)] || String(type).trim().slice(0, 40);

// "5.2", "5,2", 5.2, "" → number or null. Health sums come back as text in
// some locales; an empty or zero sum means the watch didn't record it.
const num = v => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const round = (n, d) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
// "2026-12-11T18:00:00" (the phone's local time; a zone suffix is ignored).
const START = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/;

// Checks the Shortcut's JSON and turns it into log fields. Throws with a
// message for the Shortcut on bad input.
export function parseWorkout(body) {
  if (!body || typeof body !== 'object') throw new Error('The body must be the workout JSON.');
  const type = String(body.type ?? '').trim();
  if (!type) throw new Error('type is required (e.g. "Running").');
  const m = START.exec(String(body.start ?? '').trim());
  if (!m) throw new Error('start must look like 2026-12-11T18:00:00.');
  const endM = START.exec(String(body.end ?? '').trim());
  const toMs = x => Date.UTC(+x[1].slice(0, 4), +x[1].slice(5, 7) - 1, +x[1].slice(8, 10), +x[2], +x[3], +(x[4] || 0));
  let minutes = num(body.duration_min);
  if (minutes == null && endM) minutes = num((toMs(endM) - toMs(m)) / 60000);
  if (minutes != null && minutes > 24 * 60) throw new Error('duration_min is more than a day.');
  const km = round(num(body.distance_km), 2);
  if (km != null && km > 500) throw new Error('distance_km is too large.');
  const hr = num(body.avg_hr);
  return {
    type, name: typeName(type), date: m[1],
    watchStart: `${m[1]}T${m[2]}:${m[3]}:${m[4] || '00'}`,
    watchEnd: endM ? `${endM[1]}T${endM[2]}:${endM[3]}:${endM[4] || '00'}` : null,
    durationMin: minutes == null ? null : Math.round(minutes),
    distanceKm: km,
    avgHr: hr != null && hr < 250 ? Math.round(hr) : null,
    activeKcal: num(body.active_kcal) == null ? null : Math.round(num(body.active_kcal)),
  };
}

// ─── /watch/key: a key for the Shortcut ────────────────────────────────────
export async function makeKey(request) {
  if (request.headers.get('origin') !== ORIGIN) return json({ error: 'forbidden' }, 403);
  const body = await request.json().catch(() => null);
  const cfg = firebaseCfg();
  let fb, user;
  try {
    fb = await exchangeRefreshToken(cfg, String(body?.refreshToken || ''));
    user = await lookupUser(cfg, fb.idToken);
  } catch (err) {
    if (err instanceof AuthError) return json({ error: 'signin', message: 'ההתחברות לא תקפה. התחברו שוב ונסו שוב.' }, 401);
    throw err;
  }
  if (user.uid !== fb.uid) return json({ error: 'signin', message: 'ההתחברות לא תקפה.' }, 401);
  if (!allowedEmails().includes(user.email) || !user.emailVerified) {
    return json({ error: 'not_allowed', message: `החשבון ${user.email || ''} לא מורשה.` }, 403);
  }
  const s = { idToken: fb.idToken, projectId: cfg.projectId };
  const grantId = await createGrant(s, user.uid, 'Apple Watch');
  await activateGrant(s, user.uid, grantId);
  return json({ key: seal('watch', { u: user.uid, g: grantId, f: fb.refreshToken }) });
}

// ─── /watch: save a finished watch workout ─────────────────────────────────
export async function saveWorkout(request) {
  const raw = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  const k = raw && unseal('watch', raw.trim());
  if (!k) return json({ error: 'unauthorized', message: 'Missing or invalid key.' }, 401);

  let w;
  try {
    // Parsed from the text whatever the content type: Shortcuts sends a
    // dictionary as JSON, but not always with that header.
    w = parseWorkout(JSON.parse(await request.text()));
  } catch (err) {
    return json({ error: 'bad_request', message: err instanceof SyntaxError ? 'The body must be JSON.' : err.message }, 400);
  }
  const today = todayIL();
  if (w.date > today) return json({ error: 'bad_request', message: `start is in the future (today is ${today}).` }, 400);

  const cfg = firebaseCfg();
  let s;
  try {
    const fb = await exchangeRefreshToken(cfg, k.f);
    if (fb.uid !== k.u) throw new AuthError('uid mismatch');
    s = { idToken: fb.idToken, projectId: cfg.projectId, uid: k.u };
    if (!(await grantActive(s, k.u, k.g))) return json({ error: 'unauthorized', message: 'This key was turned off.' }, 401);
  } catch (err) {
    if (err instanceof AuthError || (err instanceof FirestoreError && ['UNAUTHENTICATED', 'PERMISSION_DENIED'].includes(err.status))) {
      return json({ error: 'unauthorized', message: 'Sign-in expired. Make a new key.' }, 401);
    }
    throw err;
  }

  const root = `trainees/${k.u}`;
  // One log per watch workout, by its start time: a second send of the same
  // workout (a rerun, a retry) changes nothing.
  const logId = `watch_${w.watchStart.replace(/\D/g, '')}`;
  if (await getDoc(s, `${root}/logs/${logId}`)) return json({ saved: false, duplicate: true, logId });

  const workouts = await listDocs(s, `${root}/workouts`);
  const lib = workouts.find(x => norm(x.name) === norm(w.name));
  const sameDay = lib ? await listByDate(s, root, 'plan', w.date, w.date) : [];
  const planned = lib && sameDay.find(p => p.workoutId === lib.id && !p.doneAt);
  const now = Date.now();
  const planId = planned?.id || newDocId();
  const log = {
    kind: 'activity', workoutId: lib?.id || null, workoutName: lib?.name || w.name, date: w.date,
    startedAt: null, finishedAt: now, note: '', effort: null, durationMin: w.durationMin, exercises: [],
    ...(w.distanceKm != null || lib?.tracksDistance ? { tracksDistance: true, distanceKm: w.distanceKm } : {}),
    avgHr: w.avgHr, activeKcal: w.activeKcal,
    watchType: w.type, watchStart: w.watchStart, watchEnd: w.watchEnd,
    planId, unplanned: !planned, loggedBy: k.u, source: 'watch',
  };
  await commit(s, [
    { create: `${root}/logs/${logId}`, data: log },
    planned
      ? { update: `${root}/plan/${planId}`, data: { doneAt: now, logId } }
      : { create: `${root}/plan/${planId}`, data: { date: w.date, workoutId: lib?.id || null, workoutName: log.workoutName, doneAt: now, logId, createdAt: now, createdBy: k.u, source: 'watch' } },
    { update: `${root}/mcpGrants/${k.g}`, data: { lastUsedAt: now } },
  ]);
  return json({ saved: true, logId, date: w.date, workout: log.workoutName, planned: !!planned });
}

async function handle(request) {
  const route = new URL(request.url).searchParams.get('route');
  try {
    if (request.method === 'POST' && route === 'key') return await makeKey(request);
    if (request.method === 'POST' && route === 'log') return await saveWorkout(request);
    return json({ error: 'not_found' }, 404);
  } catch (err) {
    console.error('[watch] failed', route, err);
    return json({ error: 'server_error', message: 'Something failed. Try again.' }, 500);
  }
}

export { handle };
export const POST = handle;
