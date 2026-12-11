// Runs and pain tracking (PSY-126). A workout template can ask for distance
// (`tracksDistance`, activity workouts: a run) and for pain (`tracksPain`,
// any workout). The log then carries distanceKm, and painDuring / painAfter
// (0–10, optional), plus swelling (0–3) answered the next day.
// Pace is always computed from minutes ÷ km, never stored.
import { addDays } from './dates.js';

export const SWELLING_LABELS = ['אין', 'קלה', 'בינונית', 'חזקה'];
// The day after (and the day after that, if it was missed), the planner asks.
export const SWELLING_ASK_DAYS = 2;

// "" → null, "5,2" → 5.2.
const num = v => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

// Minutes per km as "5:30", or null when either value is missing.
export function pace(durationMin, distanceKm) {
  const min = num(durationMin), km = num(distanceKm);
  if (!(min > 0) || !(km > 0)) return null;
  const secPerKm = Math.round((min * 60) / km);
  return `${Math.floor(secPerKm / 60)}:${String(secPerKm % 60).padStart(2, '0')}`;
}

// "5 ק״מ · קצב 5:30 דק׳/ק״מ", or "" when there's no distance.
export function distanceLabel(log) {
  if (log?.distanceKm == null) return '';
  const p = pace(log.durationMin, log.distanceKm);
  return `${log.distanceKm} ק״מ${p ? ` · קצב ${p} דק׳/ק״מ` : ''}`;
}

// "כאב תוך כדי 3/10 · אחרי 2/10 · נפיחות למחרת: קלה", or "".
export function painLabel(log) {
  if (!log?.tracksPain) return '';
  const parts = [];
  if (log.painDuring != null) parts.push(`כאב תוך כדי ${log.painDuring}/10`);
  if (log.painAfter != null) parts.push(`${parts.length ? 'אחרי' : 'כאב אחרי'} ${log.painAfter}/10`);
  parts.push(`נפיחות למחרת: ${log.swelling != null ? SWELLING_LABELS[log.swelling] : 'עוד לא עודכן'}`);
  return parts.join(' · ');
}

// Logs to ask about swelling today: pain tracked, not answered yet, done
// one or two days ago. Oldest first.
export const swellingDue = (logs, today) => (logs || [])
  .filter(l => l.tracksPain && l.swelling == null && l.date < today && l.date >= addDays(today, -SWELLING_ASK_DAYS))
  .sort((a, b) => a.date.localeCompare(b.date));

// Pain fields as a session starts them, and as they go into the log.
export const painRunSession = workout => ({
  tracksPain: !!workout.tracksPain,
  tracksDistance: workout.kind === 'activity' && !!workout.tracksDistance,
  painDuring: null,
  painAfter: null,
  distanceKm: '',
});

export function painRunLog(session) {
  const out = {};
  if (session.tracksDistance) Object.assign(out, { tracksDistance: true, distanceKm: num(session.distanceKm) });
  if (session.tracksPain) Object.assign(out, { tracksPain: true, painDuring: session.painDuring ?? null, painAfter: session.painAfter ?? null, swelling: null });
  return out;
}

export const isPainLevel = v => Number.isInteger(v) && v >= 0 && v <= 10;
export const isSwellingLevel = v => Number.isInteger(v) && v >= 0 && v <= 3;
