// The consent page for the Claude.ai connector (PSY-127): /oauth.html, opened
// by Claude's sign-in. The user signs in with Firebase (or is already signed
// in on this device), sees what Claude will be able to do, and approves.
// Approving sends the user's Firebase refresh token to /oauth/approve, which
// seals it into the code Claude gets. Its own small page: no app, no
// Firestore, and no service worker.
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeApp } from 'firebase/app';
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence,
  browserPopupRedirectResolver, GoogleAuthProvider, onAuthStateChanged, signInWithPopup,
  signInWithEmailAndPassword, signOut,
} from 'firebase/auth';
import '@fontsource-variable/heebo';
import '../index.css';

const app = initializeApp({
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
});
// The same saved sign-in as the app, on this device.
const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
  popupRedirectResolver: browserPopupRedirectResolver,
});
auth.languageCode = 'he';

// The sealed request from /oauth/authorize, taken out of the address bar.
const req = new URLSearchParams(location.hash.slice(1)).get('req');
if (req) history.replaceState(null, '', location.pathname);

async function decide(body) {
  const res = await fetch('/oauth/approve', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ req, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.redirect) throw new Error(data.message || 'משהו השתבש. נסו שוב.');
  location.assign(data.redirect);
}

function Consent() {
  const [user, setUser] = useState(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => onAuthStateChanged(auth, setUser), []);

  const run = async fn => {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err.code === 'auth/invalid-credential' ? 'האימייל או הסיסמה לא נכונים.' : err.code === 'auth/popup-closed-by-user' ? '' : err.message);
      setBusy(false);
    }
  };

  if (!req) return <div className="card"><div className="error">הקישור לא שלם. חזרו ל-Claude ונסו להתחבר שוב.</div></div>;
  if (user === undefined) return <div className="center">טוען…</div>;

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <h2 style={{ margin: 0, fontSize: 20 }}>חיבור Claude לאימונים שלך</h2>
      <div>Claude (claude.ai) יוכל:</div>
      <ul style={{ margin: 0, paddingInlineStart: 20, lineHeight: 1.7 }}>
        <li>לקרוא את התוכנית, ספריית האימונים והאימונים שביצעת</li>
        <li>לרשום אימונים שביצעת, כולל ריצה (מרחק וזמן) וכאב</li>
        <li>להוסיף אימונים לתוכנית</li>
        <li>לעדכן נפיחות למחרת</li>
      </ul>
      <div className="muted">רק הנתונים שלך, לא של מתאמנים אחרים. אפשר לנתק בכל רגע.</div>

      {user ? (
        <>
          <div>מחובר/ת בתור <bdi>{user.email}</bdi></div>
          <button className="btn btn-primary btn-block" disabled={busy} onClick={() => run(() => decide({ refreshToken: user.refreshToken }))}>
            {busy ? 'מחבר…' : 'אישור'}
          </button>
          <div className="plan-actions">
            <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => decide({ deny: true }))}>ביטול</button>
            <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => signOut(auth).then(() => setBusy(false)))}>משתמש אחר</button>
          </div>
        </>
      ) : (
        <>
          <button className="btn btn-primary btn-block" disabled={busy}
            onClick={() => run(() => signInWithPopup(auth, new GoogleAuthProvider()).then(() => setBusy(false)))}>
            התחברות עם Google
          </button>
          <div className="muted" style={{ textAlign: 'center' }}>או עם אימייל וסיסמה</div>
          <input className="input" type="email" dir="ltr" autoComplete="email" placeholder="אימייל" aria-label="אימייל"
            value={email} onChange={e => setEmail(e.target.value)} />
          <input className="input" type="password" dir="ltr" autoComplete="current-password" placeholder="סיסמה" aria-label="סיסמה"
            value={password} onChange={e => setPassword(e.target.value)} />
          <button className="btn btn-block" disabled={busy || !email || !password}
            onClick={() => run(() => signInWithEmailAndPassword(auth, email.trim(), password).then(() => setBusy(false)))}>
            התחברות
          </button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => decide({ deny: true }))}>ביטול</button>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><div style={{ maxWidth: 440, margin: '24px auto', padding: '0 12px' }}><Consent /></div></StrictMode>);
