import { useState } from 'react';
import { saveAfterWorkoutMessage } from './data';
import AfterWorkoutMessage from './AfterWorkoutMessage';
import { withCode } from './errors';

// Admin only: a personal message that pops up for this trainee once, right
// after their next finished workout (AfterWorkoutMessage). The text lives only
// in the trainee's own doc.
export default function AfterMessageForm({ trainee, from }) {
  const waiting = !!trainee.afterWorkoutMessage && !trainee.afterWorkoutMessageShownAt;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sign, setSign] = useState('');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const start = () => {
    setText(waiting ? trainee.afterWorkoutMessage : '');
    setSign(trainee.afterWorkoutMessageFrom || from);
    setError('');
    setOpen(true);
  };

  const save = async message => {
    setBusy(true);
    setError('');
    try {
      await saveAfterWorkoutMessage(trainee.uid, { text: message, from: sign.trim() });
      setOpen(false);
    } catch (err) {
      console.error('[after-message] save failed', err);
      setError(withCode('השמירה נכשלה. נסו שוב.', err));
    }
    setBusy(false);
  };

  if (!open) {
    return (
      <button className="btn btn-block" style={{ marginBottom: 16 }} onClick={start}>
        {waiting ? '💌 הודעה מחכה לאימון הבא' : '💌 הודעה אחרי האימון הבא'}
      </button>
    );
  }
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <form className="meal-form" onSubmit={e => { e.preventDefault(); save(text.trim()); }}>
        <label htmlFor="after-message" className="muted">תקפוץ פעם אחת על המסך, מיד בסיום האימון הבא</label>
        <textarea id="after-message" className="input" rows={4} maxLength={500} value={text} autoFocus
          placeholder="איזו התמדה! כל הכבוד 💪" onChange={e => setText(e.target.value)} />
        <label htmlFor="after-message-from" className="muted">חתימה</label>
        <input id="after-message-from" className="input" maxLength={40} value={sign} onChange={e => setSign(e.target.value)} />
        <div className="plan-actions" style={{ marginTop: 0 }}>
          <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>{busy ? 'שומר…' : 'שמירה'}</button>
          <button type="button" className="btn" disabled={!text.trim()} onClick={() => setPreview(true)}>איך זה ייראה</button>
          {waiting && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => save('')}>ביטול ההודעה</button>}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setOpen(false)}>סגירה</button>
        </div>
        {error && <div className="error">{error}</div>}
      </form>
      {preview && <AfterWorkoutMessage message={{ text: text.trim(), from: sign.trim() }} onClose={() => setPreview(false)} />}
    </div>
  );
}
