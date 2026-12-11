// Firebase over REST, as the signed-in user (the MCP connector, PSY-127, and
// scripts/lib.mjs). There's no admin key anywhere: every call carries the
// user's own ID token, so Firestore's security rules apply as in the app.
// FIREBASE_AUTH_EMULATOR_HOST / FIRESTORE_EMULATOR_HOST point it at the
// local emulators for tests.

// ─── Firestore REST value encoding ─────────────────────────────────────────
export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: v.length ? { values: v.map(toValue) } : {} };
  if (typeof v === 'object') return { mapValue: { fields: toFields(v) } };
  throw new Error(`Unsupported value: ${v}`);
}
export const toFields = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, toValue(v)]));

export function fromValue(v) {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
  return undefined;
}
export const fromFields = fields => Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [k, fromValue(v)]));

// ─── Auth: refresh token → ID token, and who it belongs to ─────────────────
const authEmu = () => process.env.FIREBASE_AUTH_EMULATOR_HOST;
const secureTokenUrl = key => (authEmu() ? `http://${authEmu()}/securetoken.googleapis.com` : 'https://securetoken.googleapis.com') + `/v1/token?key=${key}`;
const lookupUrl = key => (authEmu() ? `http://${authEmu()}/identitytoolkit.googleapis.com` : 'https://identitytoolkit.googleapis.com') + `/v1/accounts:lookup?key=${key}`;

export class AuthError extends Error {}

// A fresh ID token for a Firebase refresh token. Throws AuthError when the
// refresh token is no longer good (revoked, user deleted or disabled).
export async function exchangeRefreshToken(cfg, refreshToken) {
  const res = await fetch(secureTokenUrl(cfg.apiKey), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 400) throw new AuthError(data.error?.message || 'invalid refresh token');
    throw new Error(`securetoken: HTTP ${res.status}`);
  }
  return {
    idToken: data.id_token,
    refreshToken: data.refresh_token || refreshToken,
    uid: data.user_id,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
  };
}

// The account behind an ID token: { uid, email, emailVerified }.
export async function lookupUser(cfg, idToken) {
  const res = await fetch(lookupUrl(cfg.apiKey), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  const data = await res.json().catch(() => ({}));
  const u = data.users?.[0];
  if (!res.ok || !u) throw new AuthError(data.error?.message || 'unknown user');
  return { uid: u.localId, email: (u.email || '').toLowerCase(), emailVerified: !!u.emailVerified };
}

// ─── Firestore REST calls. s = { idToken, projectId } ──────────────────────
const fsHost = () => (process.env.FIRESTORE_EMULATOR_HOST ? `http://${process.env.FIRESTORE_EMULATOR_HOST}` : 'https://firestore.googleapis.com');
const docsRoot = s => `projects/${s.projectId}/databases/(default)/documents`;
const base = s => `${fsHost()}/v1/${docsRoot(s)}`;

export class FirestoreError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function call(s, method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${s.idToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const where = url.split('/documents/')[1] || url.split('/documents')[1] || '';
    throw new FirestoreError(`${method} ${where}: ${data.error?.status || res.status} ${data.error?.message || ''}`.trim(), data.error?.status || String(res.status));
  }
  return data;
}

const toDoc = d => ({ id: d.name.split('/').pop(), ...fromFields(d.fields) });

// All docs of a collection path like "trainees/UID/workouts".
export async function listDocs(s, collectionPath) {
  const out = [];
  let pageToken = '';
  do {
    const data = await call(s, 'GET', `${base(s)}/${collectionPath}?pageSize=300${pageToken ? `&pageToken=${pageToken}` : ''}`);
    for (const d of data.documents || []) out.push(toDoc(d));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

export async function getDoc(s, docPath) {
  try {
    return fromFields((await call(s, 'GET', `${base(s)}/${docPath}`)).fields);
  } catch (err) {
    if (err.status === 'NOT_FOUND') return null;
    throw err;
  }
}

export async function createDoc(s, collectionPath, data) {
  return (await call(s, 'POST', `${base(s)}/${collectionPath}`, { fields: toFields(data) })).name.split('/').pop();
}

// Docs of a sub-collection whose `field` is in [from, to]. parentPath: "trainees/UID".
export async function listInRange(s, parentPath, collectionId, field, from, to) {
  const f = (op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value: toValue(value) } });
  const rows = await call(s, 'POST', `${base(s)}/${parentPath}:runQuery`, {
    structuredQuery: {
      from: [{ collectionId }],
      where: { compositeFilter: { op: 'AND', filters: [f('GREATER_THAN_OR_EQUAL', from), f('LESS_THAN_OR_EQUAL', to)] } },
    },
  });
  return rows.filter(r => r.document).map(r => toDoc(r.document));
}
export const listByDate = (s, parentPath, collectionId, from, to) => listInRange(s, parentPath, collectionId, 'date', from, to);

// Overwrites only the given fields.
export async function updateDoc(s, docPath, data) {
  const mask = Object.keys(data).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  await call(s, 'PATCH', `${base(s)}/${docPath}?${mask}`, { fields: toFields(data) });
}

// Several writes in one atomic commit:
//   { update: docPath, data }  only these fields; fails if the doc is gone
//   { create: docPath, data }  a new doc; fails if it exists
//   { delete: docPath }
export async function commit(s, writes) {
  const name = p => `${docsRoot(s)}/${p}`;
  await call(s, 'POST', `${base(s)}:commit`, {
    writes: writes.map(w => (w.delete ? { delete: name(w.delete) }
      : w.create ? { update: { name: name(w.create), fields: toFields(w.data) }, currentDocument: { exists: false } }
        : {
          update: { name: name(w.update), fields: toFields(w.data) },
          updateMask: { fieldPaths: Object.keys(w.data) },
          currentDocument: { exists: true },
        })),
  });
}

// A Firestore-style random document id, for docs created inside a commit.
export function newDocId() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, b => chars[b % chars.length]).join('');
}
