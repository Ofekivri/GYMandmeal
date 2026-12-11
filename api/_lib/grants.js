// A connection between Claude and one user: trainees/{uid}/mcpGrants/{id}
// { client, status: pending|active, refreshNonce, createdAt, activatedAt, lastUsedAt }.
// Deleting the doc disconnects Claude at once (every MCP call checks it).
// Each refresh replaces refreshNonce, so an old refresh token stops working.
// Written as the user, under the existing rules (trainees/{uid}/** is the owner's).
import { getDoc, createDoc, updateDoc } from './firestore.js';
import { randomId } from './seal.js';

const path = (uid, id) => `trainees/${uid}/mcpGrants/${id}`;

export const createGrant = (s, uid, client) =>
  createDoc(s, `trainees/${uid}/mcpGrants`, { client: String(client || 'Claude').slice(0, 80), status: 'pending', refreshNonce: null, createdAt: Date.now(), activatedAt: null, lastUsedAt: null });

// The code was exchanged: only once, so a replayed code gets nothing.
export async function activateGrant(s, uid, id) {
  const g = await getDoc(s, path(uid, id));
  if (!g || g.status !== 'pending') return null;
  const nonce = randomId();
  await updateDoc(s, path(uid, id), { status: 'active', refreshNonce: nonce, activatedAt: Date.now(), lastUsedAt: Date.now() });
  return nonce;
}

// A refresh: the nonce must be the current one. Returns the next nonce, or null.
export async function rotateGrant(s, uid, id, nonce) {
  const g = await getDoc(s, path(uid, id));
  if (!g || g.status !== 'active' || g.refreshNonce !== nonce) return null;
  const next = randomId();
  await updateDoc(s, path(uid, id), { refreshNonce: next, lastUsedAt: Date.now() });
  return next;
}

export async function grantActive(s, uid, id) {
  const g = await getDoc(s, path(uid, id));
  return g?.status === 'active';
}
