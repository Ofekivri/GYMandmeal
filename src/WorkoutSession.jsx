import { useEffect, useRef, useState } from 'react';
import { countDoneSets, durationMinutes, formatSet, sessionToLog, swapExercise, copyDownFields, copySetDown, weightUpOffer, raiseWeight, normalizeName, videoUrl, demoUrl, DEMO_CREDIT_URL } from './session';
import { newRecords } from './records';
import { shortDate, todayKey } from './dates';
import { countOf } from './hebrew';
import { withCode } from './errors';
import { EffortPicker } from './ActivitySession';
import { findExercise } from './exerciseLibrary';
import { suggestSwaps } from './swapSuggest';
import { PainQuestions } from './PainFields';
import { track, setScreen } from './track';

// Doing a workout: one exercise at a time, weight × reps per set, ✓ to mark
// a set done. Only done sets are saved. Every change goes through onChange,
// which App persists to localStorage. The summary shows new personal records
// (against logs, newest first) and can date the workout to a past day.
// An exercise can be swapped for this session only, before any of its sets
// is done, with suggested replacements (same muscle, most done first; see
// swapSuggest.js) a tap away. "▶ הדגמה" shows the exercise's 3D animation inside the app; with
// no animation (or when it can't load), "▶ סרטון" opens YouTube instead.
// When last time hit the target, "↑ להעלות ל-…" fills a heavier weight into
// the sets (weightUpFor in session.js), only on tap.
// After weight or reps are typed in a set, "↓ העתקה לסטים הבאים" copies what
// was typed to the sets below it (copySetDown).
export default function WorkoutSession({ session, logs, knownNames = new Map(), onChange, onFinish, onDiscard }) {
  const [finishing, setFinishing] = useState(false);
  const [swapName, setSwapName] = useState(null); // null = not swapping
  const [lastTyped, setLastTyped] = useState(null); // { ex, set, fields }: the set last typed in, for copying down
  const [showDemo, setShowDemo] = useState(false); // stays open from one exercise to the next
  const [failedDemo, setFailedDemo] = useState(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setScreen(finishing ? 'workout_summary' : 'workout'); }, [finishing]);

  const total = session.exercises.length;
  const idx = Math.min(session.current, total - 1);
  const ex = session.exercises[idx];
  const doneSets = countDoneSets(session);
  const demo = ex && ex.demo !== failedDemo ? demoUrl(ex.demo) : null;

  const setExercise = (i, fn) =>
    onChange({ ...session, exercises: session.exercises.map((e, j) => (j === i ? fn(e) : e)) });
  const setSet = (si, fields) =>
    setExercise(idx, e => ({ ...e, sets: e.sets.map((s, k) => (k === si ? { ...s, ...fields } : s)) }));
  const addSet = () => setExercise(idx, e => ({ ...e, sets: [...e.sets, { ...e.sets[e.sets.length - 1], done: false }] }));
  const removeSet = () => setExercise(idx, e => (e.sets.length > 1 ? { ...e, sets: e.sets.slice(0, -1) } : e));
  const goTo = i => { setError(''); setSwapName(null); setLastTyped(null); onChange({ ...session, current: i }); };

  // Typing in a set remembers which set and which fields, for copying down.
  const typeIn = (si, field, value) => {
    setLastTyped(t => {
      const same = t?.ex === idx && t.set === si;
      return { ex: idx, set: si, fields: same ? [...new Set([...t.fields, field])] : [field] };
    });
    setSet(si, { [field]: value });
  };
  const copyFields = lastTyped?.ex === idx ? copyDownFields(ex, lastTyped.set, lastTyped.fields) : [];
  // A heavier weight, suggested once last time hit the target. Logged once per
  // exercise when shown, so the report can tell how often it's taken.
  const weightUp = ex && !finishing ? weightUpOffer(ex) : null;
  const shownWeightUp = useRef(new Set());
  useEffect(() => {
    if (!weightUp || shownWeightUp.current.has(idx)) return;
    shownWeightUp.current.add(idx);
    track('weight_up_shown', { workoutId: session.workoutId, index: idx, from: weightUp.from, to: weightUp.to }, session.traineeUid);
  }, [weightUp, idx, session.workoutId, session.traineeUid]);
  const applyWeightUp = () => {
    track('weight_up', { workoutId: session.workoutId, index: idx, from: weightUp.from, to: weightUp.to }, session.traineeUid);
    setExercise(idx, e => raiseWeight(e, weightUp.to));
  };

  const copyDown = () => {
    setExercise(idx, e => copySetDown(e, lastTyped.set, copyFields));
    setLastTyped(null);
  };

  const suggestions = swapName === null ? [] : suggestSwaps(ex.name, session.exercises.map(e => e.name), logs);

  // Saved with the spelling already in use, as in the workout editor.
  // rank: the suggestion's place (1 = first), or null when typed.
  const swap = (picked = swapName, rank = null) => {
    const typed = picked.trim().replace(/\s+/g, ' ');
    if (!typed) return setError('כתבו את שם התרגיל החדש.');
    const name = knownNames.get(normalizeName(typed)) || typed;
    setError('');
    setSwapName(null);
    setLastTyped(null);
    if (normalizeName(name) === normalizeName(ex.name)) return;
    // Which exercises get swapped, and for what (a machine that's always busy?).
    // Names are typed text, so only library names are logged; the real names
    // are in the saved log (workoutId + date) and the template (index).
    const from = findExercise(ex.name)?.name, to = findExercise(name)?.name;
    track('exercise_swap', { workoutId: session.workoutId, index: idx, from, to, inLibrary: !!to, suggested: rank }, session.traineeUid);
    setExercise(idx, e => swapExercise(e, name, logs));
  };

  const today = todayKey();

  const save = async () => {
    if (doneSets === 0) return setError('סמנו לפחות סט אחד כבוצע (✓) לפני השמירה.');
    if (!session.effort) return setError('בחרו מד מאמץ לפני השמירה.');
    if (session.date > today) return setError('אי אפשר לרשום אימון בתאריך עתידי.');
    setError('');
    setBusy(true);
    try {
      await onFinish();
    } catch (err) {
      console.error('[session] save failed', err);
      setError(withCode('השמירה נכשלה. האימון עדיין שמור במכשיר, נסו שוב.', err));
      setBusy(false);
    }
  };

  const header = (
    <div className="header">
      <div>
        <h2 style={{ fontSize: 18, margin: 0 }}>{session.workoutName}</h2>
        <div className="muted">{countOf(doneSets, 'סט אחד בוצע', 'סטים בוצעו')} · {durationMinutes(session.startedAt, Date.now())} דק׳</div>
      </div>
      <button className={`btn ${confirmExit ? 'btn-danger' : 'btn-ghost'}`}
        onClick={() => (confirmExit ? onDiscard() : setConfirmExit(true))}>
        {confirmExit ? 'לצאת בלי לשמור?' : 'יציאה'}
      </button>
    </div>
  );

  if (total === 0) {
    return <div>{header}<p className="muted">אין תרגילים באימון הזה. ערכו אותו ברשימת האימונים.</p></div>;
  }

  if (finishing) {
    const log = sessionToLog(session);
    const records = newRecords(log, (logs || []).filter(l => l.date <= log.date));
    return (
      <div>
        {header}
        <div className="card">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>סיכום</div>
          <div className="list" style={{ gap: 6 }}>
            {session.exercises.map((e, i) => {
              const done = e.sets.filter(s => s.done).length;
              const record = records.find(r => r.name === e.name);
              return (
                <div key={i}>
                  <div className="plan-row">
                    <span style={{ flex: 1 }}>{e.name}</span>
                    <span className={done ? '' : 'muted'}>{done}/{e.sets.length} סטים</span>
                  </div>
                  {record && <span className="badge pr">🏆 שיא חדש: <bdi dir="ltr">{formatSet(record.set)}</bdi></span>}
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>מד מאמץ: כמה קשה היה האימון?</div>
            <EffortPicker value={session.effort} onChange={effort => { setError(''); onChange({ ...session, effort }); }} />
          </div>
          {session.tracksPain && (
            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <PainQuestions session={session} onChange={fields => onChange({ ...session, ...fields })} />
            </div>
          )}
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="session-note">הערה לאימון (לא חובה)</label>
            <textarea id="session-note" className="input" rows={2} value={session.note}
              onChange={e => onChange({ ...session, note: e.target.value })} />
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="session-date">תאריך האימון</label>
            <input id="session-date" type="date" className="input" max={today} value={session.date || today}
              onChange={e => onChange({ ...session, date: e.target.value && e.target.value !== today ? e.target.value : null })} />
          </div>
        </div>
        {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
        <div className="actions">
          <button className="btn" onClick={() => { setFinishing(false); setError(''); }} disabled={busy}>חזרה לאימון</button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'שומר…' : 'שמירת האימון'}</button>
        </div>
      </div>
    );
  }

  const target = [
    ex.target.sets && ex.target.reps ? `${ex.target.sets} × ${ex.target.reps}` : null,
    ex.target.weight != null ? `${ex.target.weight} ק״ג` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div>
      {header}

      <div className="ex-chips" aria-label="תרגילים">
        {session.exercises.map((e, i) => {
          const done = e.sets.filter(s => s.done).length;
          const state = done === e.sets.length ? 'done' : done > 0 ? 'partial' : '';
          return (
            <button key={i} className={`ex-chip ${state}${i === idx ? ' current' : ''}`}
              onClick={() => goTo(i)} aria-label={`תרגיל ${i + 1}: ${e.name}`} data-track={`תרגיל ${i + 1}`}>{i + 1}</button>
          );
        })}
      </div>

      <div className="card">
        <div className="plan-row">
          <span className="muted" style={{ flex: 1 }}>תרגיל {idx + 1} מתוך {total}</span>
          {demo ? (
            <button className="video-link" onClick={() => setShowDemo(v => !v)} aria-expanded={showDemo}>
              {showDemo ? 'הסתרת ההדגמה' : '▶ הדגמה'}
            </button>
          ) : (
            <a className="video-link" href={videoUrl(ex.name, ex.video)} target="_blank" rel="noopener noreferrer">▶ סרטון</a>
          )}
          {swapName === null && !ex.sets.some(s => s.done) && (
            <button className="btn btn-ghost btn-small" onClick={() => setSwapName('')}>החלפת תרגיל</button>
          )}
        </div>
        <div style={{ fontSize: 20, fontWeight: 700, margin: '2px 0 4px' }}>{ex.name}</div>
        {swapName !== null && (
          <div style={{ margin: '8px 0' }}>
            {suggestions.length > 0 && (
              <>
                <div className="muted swap-hint">מומלצים (אותו שריר, מה שעשיתם הכי הרבה קודם):</div>
                <div className="swap-suggestions">
                  {suggestions.map((s, i) => (
                    <button key={s.name} className="btn btn-ghost btn-small swap-suggestion" onClick={() => swap(s.name, i + 1)}
                      data-track="swap_suggestion" data-track-detail={String(i + 1)}>
                      {s.name}{s.count > 0 && <span className="muted"> · {countOf(s.count, 'פעם אחת', 'פעמים')}</span>}
                    </button>
                  ))}
                </div>
                <div className="muted swap-hint">או כתבו שם אחר:</div>
              </>
            )}
            <datalist id="swap-exercise-names">
              {[...knownNames.values()].map(n => <option key={n} value={n} />)}
            </datalist>
            <input className="input" list="swap-exercise-names" value={swapName} placeholder="שם התרגיל החדש"
              aria-label="שם התרגיל החדש" autoFocus={suggestions.length === 0} onChange={e => setSwapName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') swap(); }} />
            <div className="plan-actions">
              <button className="btn btn-primary btn-small" onClick={() => swap()}>החלפה</button>
              <button className="btn btn-ghost btn-small" onClick={() => { setSwapName(null); setError(''); }}>ביטול</button>
            </div>
          </div>
        )}
        {demo && showDemo && (
          <div className="demo">
            <img src={demo} alt={`הדגמה: ${ex.name}`} width="180" height="180" onError={() => setFailedDemo(ex.demo)} />
            <a className="demo-credit" href={DEMO_CREDIT_URL} target="_blank" rel="noopener noreferrer">אנימציה: AscendAPI</a>
          </div>
        )}
        {target && <div className="muted">יעד: {target}</div>}
        {ex.note && <div className="muted">{ex.note}</div>}
        {ex.last && (
          <div className="last-time">
            פעם קודמת ({shortDate(ex.last.date)}):{' '}
            {ex.last.sets.map((s, i) => (
              <span key={i}>{i > 0 && ' · '}<bdi dir="ltr">{formatSet(s)}</bdi></span>
            ))}
          </div>
        )}
        {weightUp && (
          <div className="weight-up">
            <div>בפעם שעברה הגעתם ליעד עם <bdi dir="ltr">{weightUp.from}</bdi> ק״ג 💪</div>
            <button className="btn btn-block copy-down" onClick={applyWeightUp} data-track="↑ להעלות משקל">
              ↑ להעלות ל-<bdi dir="ltr">{weightUp.to}</bdi> ק״ג
            </button>
          </div>
        )}

        <div className="sets">
          <div className="set-row set-head muted">
            <span>סט</span><span>משקל (ק״ג)</span><span>חזרות</span><span />
          </div>
          {ex.sets.map((s, si) => (
            <div key={si} className={`set-row${s.done ? ' done' : ''}`}>
              <span className="muted">{si + 1}</span>
              <input className="input" inputMode="decimal" value={s.weight} placeholder="—" aria-label={`משקל סט ${si + 1}`}
                onChange={e => typeIn(si, 'weight', e.target.value)} />
              <input className="input" inputMode="numeric" value={s.reps} aria-label={`חזרות סט ${si + 1}`}
                onChange={e => typeIn(si, 'reps', e.target.value)} />
              <button className={`check${s.done ? ' on' : ''}`} onClick={() => setSet(si, { done: !s.done })}
                aria-label={s.done ? `ביטול סימון סט ${si + 1}` : `סימון סט ${si + 1} כבוצע`} aria-pressed={s.done}>✓</button>
            </div>
          ))}
        </div>
        {copyFields.length > 0 && (
          <button className="btn btn-block copy-down" onClick={copyDown}
            data-track="↓ העתקה לסטים הבאים" data-track-detail={copyLabel(ex.sets[lastTyped.set], copyFields)}>
            ↓ העתקה לסטים הבאים: {copyLabel(ex.sets[lastTyped.set], copyFields)}
          </button>
        )}
        <div className="plan-actions">
          <button className="btn btn-ghost" onClick={addSet}>+ הוספת סט</button>
          {ex.sets.length > 1 && <button className="btn btn-ghost" onClick={removeSet}>הסרת הסט האחרון</button>}
        </div>
      </div>

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}

      <div className="actions">
        <button className="btn" onClick={() => goTo(idx - 1)} disabled={idx === 0}>הקודם</button>
        {idx < total - 1 ? (
          <button className="btn btn-primary" onClick={() => goTo(idx + 1)}>הבא</button>
        ) : (
          <button className="btn btn-primary" onClick={() => setFinishing(true)}>סיום אימון</button>
        )}
      </div>
      {idx < total - 1 && (
        <button className="btn btn-ghost btn-block" style={{ marginTop: 8 }} onClick={() => setFinishing(true)}>סיום מוקדם</button>
      )}
    </div>
  );
}

// What the copy button writes into the sets below: "30 ק״ג", "8 חזרות", or
// "30 ק״ג × 8" (short enough for one line on a narrow phone).
function copyLabel(set, fields) {
  const weight = `${String(set.weight).trim()} ק״ג`;
  const reps = String(set.reps).trim();
  if (fields.length === 2) return `${weight} × ${reps}`;
  if (fields[0] === 'weight') return weight;
  return reps === '1' ? 'חזרה אחת' : `${reps} חזרות`;
}
