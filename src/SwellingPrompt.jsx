import { useState } from 'react';
import { setSwelling } from './data';
import { swellingDue } from './painRun';
import { dayLabel } from './dates';
import { withCode } from './errors';
import { SwellingPicker } from './PainFields';

// On the planner, for the trainee themself: workouts with pain tracking from
// the last two days still waiting for next-day swelling (painRun.js).
export default function SwellingPrompt({ uid, logs, today }) {
  const [error, setError] = useState('');
  const due = swellingDue(logs, today);
  if (!due.length) return null;
  const answer = async (log, swelling) => {
    setError('');
    try {
      await setSwelling(uid, log, swelling);
    } catch (err) {
      console.error('[swelling] save failed', err);
      setError(withCode('השמירה נכשלה. נסו שוב.', err));
    }
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      {due.map(log => (
        <div key={log.id} style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>איך הנפיחות אחרי {log.workoutName} מ{dayLabel(log.date)}?</div>
          <SwellingPicker value={null} onChange={n => answer(log, n)} label="נפיחות למחרת" />
        </div>
      ))}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
