// Usage logging, to learn from how the app is really used (PSY-122).
//
// Logged by itself, with nothing to add per feature: every tap on a button or
// link (its label), select and date changes, each screen and the time on it
// (in the foreground), the app opening, going to the background and coming
// back, how fast it opens, the network going off and on, crashes, failed
// loads, console errors and warnings, and every error or notice shown on
// screen. data.js adds an event for every change to the data (trackWrite),
// and a few screens add what none of that can see (a workout started or
// thrown away, an exercise swapped). Typed text (meals, notes) is never
// logged: events carry ids to join with the data instead. A button whose
// label holds typed text gets a fixed one with data-track="…" (and an
// optional data-track-detail="…").
//
// Events are stored per session in trainees/{uid}/events/{sessionId}, under
// the signed-in user (the rules already cover everything under
// trainees/{uid}), and appended with arrayUnion, so sending the same events
// twice changes nothing. The app never reads them; scripts/events.mjs does.
// Until the server has them they wait in an outbox in localStorage, so a
// closed app or a weak signal loses nothing. The outbox is capped: the
// workout draft lives in localStorage too and must always fit.
//
// Nothing here may break the app: every way in swallows its own errors.
import { doc, setDoc, arrayUnion } from 'firebase/firestore';
import { db } from './firebase';
import { BUILD_ID } from './errors';
import { toKey } from './dates';

const OUTBOX_KEY = 'gym_events_v1';
const DEVICE_KEY = 'gym_device_v1';
const MAX_OUTBOX = 600; // events (~150 KB at most)
const FLUSH_DELAY_MS = 30 * 1000; // what's waiting goes out within 30 s,
const FLUSH_AT = 40; // or at once when this many wait
const MAX_BATCH = 200; // events per write
const SESSION_GAP_MS = 30 * 60 * 1000; // away this long (background or idle) = a new session
const MAX_SESSION_EVENTS = 2000; // keeps a session doc far below Firestore's 1 MiB
const SLOW_WRITE_MS = 5000;
const MAX_ERRORS = 40; // error events per session, so a loop can't flood the log
const SAME_ERROR_MAX = 3;

const enabled = !!db && typeof window !== 'undefined';

const pad = n => String(n).padStart(2, '0');
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function randomId(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = globalThis.crypto?.getRandomValues
    ? globalThis.crypto.getRandomValues(new Uint8Array(length))
    : Array.from({ length }, () => Math.floor(Math.random() * 256));
  return Array.from(bytes, b => chars[b % chars.length]).join('');
}

// Our own code never logs what it causes itself (a console warning from a
// write of ours, say): every way in runs through here, and a console call
// made inside it is skipped.
let inside = false;
function guarded(fn) {
  if (inside) return;
  inside = true;
  try {
    fn();
  } catch {
    // Never break the app.
  } finally {
    inside = false;
  }
}

// ─── Outbox ────────────────────────────────────────────────────────────────
// { sessions: { [id]: { uid, ...doc fields } }, events: [{ sid, e }] }, where
// e is the event as stored. A session's uid is null until someone signs in.

function readOutbox() {
  try {
    const saved = JSON.parse(localStorage.getItem(OUTBOX_KEY) || 'null');
    if (saved?.sessions && Array.isArray(saved.events)) {
      saved.events = saved.events.filter(x => saved.sessions[x?.sid] && x.e);
      return saved;
    }
  } catch {
    // Unreadable, or no storage: start empty.
  }
  return { sessions: {}, events: [] };
}

const box = enabled ? readOutbox() : { sessions: {}, events: [] };

function saveOutbox() {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(box));
  } catch {
    // Full or no storage: the events still go out from memory.
  }
}

// Drops sessions with nothing left to send (except the current one).
function prune() {
  const used = new Set(box.events.map(x => x.sid));
  for (const id of Object.keys(box.sessions)) {
    if (id !== session?.id && !used.has(id)) delete box.sessions[id];
  }
}

function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) localStorage.setItem(DEVICE_KEY, (id = randomId(8)));
    return id;
  } catch {
    return 'no-storage';
  }
}

// ─── Sessions and events ───────────────────────────────────────────────────

const DEVICE = enabled ? deviceId() : '';
let session = null; // { id, seq, lastAt, errors, seen }
let uid = null; // the signed-in user: events are sent only for them
let authKnown = false;
let openedSignedIn = false;
let readyLogged = false;
let screen = 'loading';
let screenFgMs = 0; // foreground time on the current screen so far
let fgSince = null; // when the current stretch in the foreground began (null: in the background)
let visibleSince = Date.now();
let hiddenSince = null;

const standalone = () => !!(window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone);

function startSession(reason, props = {}) {
  const now = Date.now();
  const d = new Date(now);
  const id = `${toKey(d)}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${randomId(4)}`;
  session = { id, seq: 0, lastAt: now, errors: 0, seen: new Map() };
  box.sessions[id] = {
    uid,
    startedAt: now,
    device: DEVICE,
    build: BUILD_ID,
    ua: clip(navigator.userAgent, 250),
    standalone: standalone(),
    viewport: `${window.innerWidth}x${window.innerHeight}`,
  };
  log('app_open', {
    reason,
    online: navigator.onLine,
    sw: !!navigator.serviceWorker?.controller,
    net: navigator.connection?.effectiveType,
    ...props,
  });
}

// Only plain values; strings clipped.
function clean(props) {
  const out = {};
  for (const [key, value] of Object.entries(props || {})) {
    if (typeof value === 'string') out[key] = clip(value, 300);
    else if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value;
    } else if (typeof value === 'boolean' || value === null) out[key] = value;
    else if (Array.isArray(value)) out[key] = clip(value.join(','), 300);
  }
  return out;
}

function log(event, props, traineeUid) {
  const now = Date.now();
  if (!session) startSession('load');
  else if (now - session.lastAt > SESSION_GAP_MS) startSession('idle');
  else if (session.seq >= MAX_SESSION_EVENTS) startSession('split');
  session.lastAt = now;
  const fields = clean(props);
  // Acting on someone else's data (the admin): whose.
  if (traineeUid && traineeUid !== uid) fields.trainee = traineeUid;
  box.events.push({ sid: session.id, e: { ...fields, seq: ++session.seq, at: now, event, screen } });
  if (box.events.length > MAX_OUTBOX) box.events.splice(0, box.events.length - MAX_OUTBOX);
  saveOutbox();
  scheduleFlush();
}

// The same error over and over (a failing listener, a render loop) is
// logged a few times, with a count.
function logError(event, props) {
  if (!session) startSession('load');
  const key = `${event}:${props.message || props.src || ''}`;
  const count = (session.seen.get(key) || 0) + 1;
  session.seen.set(key, count);
  if (count > SAME_ERROR_MAX || session.errors >= MAX_ERRORS) return;
  session.errors += 1;
  log(event, count > 1 ? { ...props, repeat: count } : props);
}

// Firebase's own warnings start with a timestamp and name a stream id, so
// the same warning would never look the same twice.
const consoleText = args => args.map(errorText).join(' ')
  .replace(/^\[\d{4}-\d\d-\d\dT[\d:.]+Z\]\s*/, '')
  .replace(/\b0x[0-9a-f]+\b/gi, '0x…');

function errorText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const text = [value.code, value.message || value.name].filter(Boolean).join(' ');
    if (text) return text;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

const stackOf = err => (err?.stack ? String(err.stack).split('\n').slice(0, 4).map(s => s.trim()).join(' | ') : undefined);

// ─── Sending ───────────────────────────────────────────────────────────────

const inflight = new Set(); // "sessionId:seq" being written right now
const keyOf = x => `${x.sid}:${x.e.seq}`;
let flushTimer = null;
let retryAt = 0;
let retryMs = 0;

const waiting = () => box.events.filter(x => box.sessions[x.sid]?.uid === uid && !inflight.has(keyOf(x)));

function scheduleFlush() {
  if (!uid) return;
  if (waiting().length >= FLUSH_AT) flushNow();
  else if (!flushTimer) flushTimer = setTimeout(() => guarded(flushNow), FLUSH_DELAY_MS);
}

function flushNow() {
  clearTimeout(flushTimer);
  flushTimer = null;
  if (!uid || Date.now() < retryAt) return;
  const bySession = new Map();
  for (const x of waiting()) {
    const list = bySession.get(x.sid) || [];
    if (list.length < MAX_BATCH) list.push(x);
    bySession.set(x.sid, list);
  }
  for (const [id, list] of bySession) send(id, list);
}

// Offline, the write waits in Firestore's on-device queue and this promise
// settles only once the server has it; until then the events stay in the
// outbox too (sent again after a restart, which changes nothing).
function send(id, list) {
  const { uid: owner, ...fields } = box.sessions[id];
  const keys = list.map(keyOf);
  // Denied or rejected: try again later, less and less often.
  const backOff = () => {
    retryMs = Math.min(Math.max(retryMs * 2, 30 * 1000), 30 * 60 * 1000);
    retryAt = Date.now() + retryMs;
  };
  let write;
  try {
    write = setDoc(doc(db, 'trainees', owner, 'events', id), { ...fields, events: arrayUnion(...list.map(x => x.e)) }, { merge: true });
  } catch {
    backOff();
    return;
  }
  keys.forEach(k => inflight.add(k));
  write
    .then(() => guarded(() => {
      const sent = new Set(keys);
      box.events = box.events.filter(x => !sent.has(keyOf(x)));
      prune();
      saveOutbox();
      retryMs = 0;
    }), backOff)
    .finally(() => guarded(() => {
      keys.forEach(k => inflight.delete(k));
      if (waiting().length) scheduleFlush();
    }));
}

// ─── API ───────────────────────────────────────────────────────────────────

// traineeUid: whose data it was about, when that may be someone else's.
export function track(event, props = {}, traineeUid = null) {
  if (enabled) guarded(() => log(event, props, traineeUid));
}

// A write to the data: logged as it starts, and again if it fails, or if the
// server took long to confirm it (a weak signal, or offline). Returns the
// write itself.
export function trackWrite(event, traineeUid, props, write) {
  track(event, props, traineeUid);
  const started = Date.now();
  Promise.resolve(write).then(() => {
    const ms = Date.now() - started;
    if (ms >= SLOW_WRITE_MS) track('write_slow', { op: event, ms });
  }, err => track('write_failed', { op: event, error: errorText(err) }));
  return write;
}

// Sends what's waiting now (the app going to the background, say).
export function flush() {
  if (enabled) guarded(flushNow);
}

// From the auth listener. The first answer times the sign-in check; after
// that it's a sign-in or a sign-out. The signed-in user owns the current
// session, and any session from this device that nobody owned yet (the
// login screen before they signed in). Another account signing in on the
// same page starts a session of its own.
export function trackUser(user) {
  if (!enabled) return;
  guarded(() => {
    const next = user?.uid || null;
    const provider = user?.providerData?.[0]?.providerId || null;
    const first = !authKnown;
    if (!first && next === uid) return;
    authKnown = true;
    if (!next) {
      // Already signed out, so nothing more can be sent for them: the rest
      // waits on this device until they sign in here again (the sign-out
      // button sends what it can just before).
      uid = null;
      if (first) log('auth_ready', { ms: Math.round(performance.now()), signedIn: false });
      else log('sign_out');
      return;
    }
    if (first) openedSignedIn = true;
    uid = next;
    retryAt = 0; // a write that failed for whoever was here before shouldn't hold this one back
    retryMs = 0;
    const owner = session && box.sessions[session.id]?.uid;
    if (owner && owner !== next) startSession('user');
    for (const meta of Object.values(box.sessions)) if (!meta.uid) meta.uid = next;
    if (first) log('auth_ready', { ms: Math.round(performance.now()), signedIn: true, provider });
    else log('sign_in', { provider });
    flushNow();
  });
}

// The screen now shown. Logs the time spent on the one before, in the
// foreground only.
export function setScreen(name) {
  if (!enabled || !name || name === screen) return;
  guarded(() => {
    const now = Date.now();
    const prev = screen;
    const prevMs = screenFgMs + (fgSince ? now - fgSince : 0);
    screen = name;
    screenFgMs = 0;
    if (fgSince) fgSince = now;
    log('screen', { prev, prevMs });
  });
}

// The first screen with data is up: how long the open took, from the tap on
// the icon. Once per page load, and only when it opened signed in (not after
// a stop at the login screen).
export function appReady(props = {}) {
  if (readyLogged || !openedSignedIn) return;
  readyLogged = true;
  track('app_ready', { ms: Math.round(performance.now()), ...props });
}

// ─── Logged by itself ──────────────────────────────────────────────────────

const TAPPABLE = 'button, a[href], [role="button"]';
const MESSAGES = '.error, .info';

function tapLabel(el) {
  const fixed = el.getAttribute('data-track');
  const own = fixed || el.getAttribute('aria-label') || el.textContent;
  // Effort "7" alone says little: "מד מאמץ: 7".
  const group = el.parentElement?.closest('[role="radiogroup"], [role="tablist"]')?.getAttribute('aria-label');
  return { label: clip(group ? `${group}: ${own}` : own, 80), detail: fixed ? el.getAttribute('data-track-detail') || undefined : undefined };
}

function fieldLabel(el) {
  return clip(el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.id || el.name, 80);
}

function onVisibilityChange() {
  const now = Date.now();
  if (document.visibilityState === 'hidden') {
    if (fgSince) screenFgMs += now - fgSince;
    fgSince = null;
    hiddenSince = now;
    log('app_hidden', { visibleMs: now - visibleSince });
    flushNow();
    return;
  }
  const awayMs = hiddenSince ? now - hiddenSince : 0;
  hiddenSince = null;
  visibleSince = now;
  fgSince = now;
  if (awayMs > SESSION_GAP_MS) startSession('resume', { awayMin: Math.round(awayMs / 60000) });
  else log('app_visible', { awayMs });
}

// Errors and notices shown on screen (.error / .info), whatever shows them:
// validation ("בחרו מד מאמץ לפני השמירה."), failures with their code, and
// confirmations ("האימון נשמר.").
function onMutations(records) {
  const shown = new Set();
  const add = el => el && shown.add(el);
  for (const r of records) {
    if (r.type === 'characterData') {
      add(r.target.parentElement?.closest(MESSAGES));
      continue;
    }
    for (const node of r.addedNodes) {
      if (node.nodeType === Node.TEXT_NODE) add(node.parentElement?.closest(MESSAGES));
      else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(MESSAGES)) add(node);
        node.querySelectorAll(MESSAGES).forEach(add);
      }
    }
  }
  for (const el of shown) {
    const text = clip(el.textContent, 160);
    if (el.isConnected && text) log(el.classList.contains('error') ? 'error_shown' : 'notice_shown', { text });
  }
}

function listen() {
  document.addEventListener('visibilitychange', () => guarded(onVisibilityChange));
  window.addEventListener('pagehide', () => guarded(flushNow));
  window.addEventListener('online', () => guarded(() => log('network', { online: true })));
  window.addEventListener('offline', () => guarded(() => log('network', { online: false })));

  // Capture phase: runs before the app's own handler changes the screen.
  document.addEventListener('click', e => guarded(() => {
    const el = e.target instanceof Element ? e.target.closest(TAPPABLE) : null;
    if (el) log('tap', tapLabel(el));
  }), true);

  document.addEventListener('change', e => guarded(() => {
    const el = e.target;
    if (el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === 'date')) {
      log('change', { label: fieldLabel(el), value: clip(el.value, 60) });
    }
  }), true);

  // Capture phase also sees what failed to load (an animation GIF, say).
  window.addEventListener('error', e => guarded(() => {
    const t = e.target;
    if (t && t !== window && t.tagName) {
      const src = t.currentSrc || t.src || t.href || '';
      logError('load_error', { tag: t.tagName.toLowerCase(), src: src.startsWith('data:') ? 'data:' : clip(src, 160) });
      return;
    }
    const file = e.filename ? `${e.filename.split('/').pop()}:${e.lineno}:${e.colno}` : undefined;
    logError('js_error', { message: errorText(e.error || e.message), src: file, stack: stackOf(e.error) });
  }), true);

  window.addEventListener('unhandledrejection', e => guarded(() => {
    logError('promise_error', { message: errorText(e.reason), stack: stackOf(e.reason) });
  }));

  // Every console error and warning: the app's own ("[plan] write failed")
  // and Firebase's (a lost connection at the gym). Production only, so
  // devtools still link each message to the line that wrote it.
  if (import.meta.env.PROD) {
    for (const level of ['error', 'warn']) {
      const original = console[level];
      if (typeof original !== 'function') continue;
      console[level] = function (...args) {
        original.apply(this, args);
        guarded(() => logError(`console_${level}`, { message: consoleText(args) }));
      };
    }
  }

  const observe = () => new MutationObserver(records => guarded(() => onMutations(records)))
    .observe(document.body, { childList: true, subtree: true, characterData: true });
  if (document.body) observe();
  else document.addEventListener('DOMContentLoaded', observe);
}

if (enabled) {
  guarded(() => {
    prune();
    if (document.visibilityState === 'hidden') hiddenSince = Date.now();
    else fgSince = Date.now();
    startSession('load', { nav: performance.getEntriesByType?.('navigation')?.[0]?.type });
    listen();
  });
}
