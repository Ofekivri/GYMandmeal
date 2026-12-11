import { pace, SWELLING_LABELS } from './painRun';

// Pain 0–10: tap a number, tap it again to clear (pain is optional).
export function PainPicker({ label, value, onChange }) {
  return (
    <div>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{label}</div>
      <div className="pain-grid" role="radiogroup" aria-label={label}>
        {Array.from({ length: 11 }, (_, n) => (
          <button key={n} type="button" role="radio" aria-checked={value === n}
            className={`effort effort-${n <= 3 ? 'easy' : n <= 6 ? 'mid' : 'hard'}${value === n ? ' on' : ''}`}
            onClick={() => onChange(value === n ? null : n)}>{n}</button>
        ))}
      </div>
      <div className="muted" style={{ marginTop: 6 }}>0 = בלי כאב · 10 = הכאב הכי חזק (לא חובה)</div>
    </div>
  );
}

// Swelling 0–3.
export function SwellingPicker({ value, onChange, label = 'נפיחות' }) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {SWELLING_LABELS.map((text, n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n}
          className={`chip${value === n ? ' on' : ''}`} onClick={() => onChange(n)}>{text}</button>
      ))}
    </div>
  );
}

// Distance in km, with the pace computed from the minutes.
export function DistanceField({ id, value, minutes, onChange }) {
  const p = pace(minutes, value);
  return (
    <div className="field">
      <label htmlFor={id}>מרחק (ק״מ)</label>
      <input id={id} className="input" inputMode="decimal" value={value} placeholder="5" onChange={e => onChange(e.target.value)} />
      {p && <div className="muted">קצב: <bdi dir="ltr">{p}</bdi> דק׳/ק״מ</div>}
    </div>
  );
}

// The pain questions on a finished workout's summary.
export function PainQuestions({ session, onChange }) {
  if (!session.tracksPain) return null;
  return (
    <>
      <PainPicker label="כאב תוך כדי האימון" value={session.painDuring ?? null} onChange={painDuring => onChange({ painDuring })} />
      <PainPicker label="כאב אחרי האימון" value={session.painAfter ?? null} onChange={painAfter => onChange({ painAfter })} />
      <div className="muted">מחר נשאל על נפיחות.</div>
    </>
  );
}
