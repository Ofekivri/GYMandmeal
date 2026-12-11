// OAuth 2.1 for the Claude.ai connector (PSY-127), with Firebase Auth as the
// sign-in. Claude registers itself (DCR), sends the user here to sign in and
// approve, then trades the code for tokens (PKCE S256). The tokens carry the
// user's own Firebase refresh token, sealed, so every call to Firestore runs
// as the user under the existing rules: no admin key anywhere.
// Routes (vercel.json rewrites to ?route=):
//   GET  /.well-known/oauth-protected-resource[/mcp]  prm
//   GET  /.well-known/oauth-authorization-server      asm
//   POST /oauth/register   register (DCR)
//   GET  /oauth/authorize  authorize → the consent page /oauth.html
//   POST /oauth/approve    approve (from the consent page)
//   POST /oauth/token      token
import { ORIGIN, MCP_URL, REDIRECT_URIS, SCOPE, allowedEmails, firebaseCfg } from './_lib/config.js';
import { seal, unseal, sign, verify, pkceMatches, randomId } from './_lib/seal.js';
import { exchangeRefreshToken, lookupUser, AuthError } from './_lib/firestore.js';
import { createGrant, activateGrant, rotateGrant } from './_lib/grants.js';

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
});
const oauthError = (error, description, status = 400) => json({ error, error_description: description }, status);
const html = (body, status) => new Response(`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:24px">${body}</body></html>`, {
  status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
});
const escapeHtml = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const CODE_TTL_MS = 5 * 60 * 1000;
const CONSENT_TTL_MS = 15 * 60 * 1000;

export const protectedResource = () => json({
  resource: MCP_URL,
  authorization_servers: [ORIGIN],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'GYMandmeal',
});

// No client_id_metadata_document_supported: Claude then registers with DCR.
export const authServer = () => json({
  issuer: ORIGIN,
  authorization_endpoint: `${ORIGIN}/oauth/authorize`,
  token_endpoint: `${ORIGIN}/oauth/token`,
  registration_endpoint: `${ORIGIN}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [SCOPE, 'offline_access'],
});

// DCR (RFC 7591). Stateless: the client_id is the signed registration. Only
// the allowed redirect URIs (Claude's) can be registered.
export async function register(request) {
  const body = await request.json().catch(() => null);
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length) return oauthError('invalid_redirect_uri', 'redirect_uris is required');
  const bad = uris.filter(u => !REDIRECT_URIS.includes(u));
  if (bad.length) return oauthError('invalid_redirect_uri', `Not allowed: ${bad.join(', ')}`);
  if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') {
    return oauthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none")');
  }
  const name = String(body.client_name || 'Claude').slice(0, 80);
  const issuedAt = Math.floor(Date.now() / 1000);
  return json({
    client_id: sign('client', { r: uris, n: name, iat: issuedAt }),
    client_id_issued_at: issuedAt,
    client_name: name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, 201);
}

const clientOf = clientId => {
  const c = verify('client', clientId);
  return c && Array.isArray(c.r) ? c : null;
};

// Checks the request, then hands it (sealed) to the consent page. Errors
// about the client or redirect are shown here and never redirected.
export function authorize(request) {
  const q = new URL(request.url).searchParams;
  const client = clientOf(q.get('client_id'));
  const redirectUri = q.get('redirect_uri');
  if (!client) return html('<h3>החיבור נכשל</h3><p>הלקוח לא רשום. נסו להוסיף את ה-connector מחדש.</p>', 400);
  if (!redirectUri || !client.r.includes(redirectUri) || !REDIRECT_URIS.includes(redirectUri)) {
    return html('<h3>החיבור נכשל</h3><p>כתובת החזרה לא מורשית.</p>', 400);
  }
  const back = (error, description) => {
    const u = new URL(redirectUri);
    u.searchParams.set('error', error);
    if (description) u.searchParams.set('error_description', description);
    if (q.get('state')) u.searchParams.set('state', q.get('state'));
    return Response.redirect(u.toString(), 302);
  };
  if (q.get('response_type') !== 'code') return back('unsupported_response_type');
  if (!q.get('code_challenge') || q.get('code_challenge_method') !== 'S256') return back('invalid_request', 'PKCE S256 is required');
  const resource = q.get('resource');
  if (resource && resource.replace(/\/$/, '') !== MCP_URL) return back('invalid_target', `Unknown resource ${resource}`);
  const consent = seal('consent', {
    c: q.get('client_id'), r: redirectUri, s: q.get('state') || null, cc: q.get('code_challenge'),
    n: client.n, exp: Date.now() + CONSENT_TTL_MS,
  });
  // In the fragment, so it stays out of server logs and Referer headers.
  return Response.redirect(`${ORIGIN}/oauth.html#req=${consent}`, 302);
}

const withParams = (uri, params) => {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
};

// The consent page posts the user's Firebase refresh token here when they
// approve (or { deny: true }). Same-origin only.
export async function approve(request) {
  if (request.headers.get('origin') !== ORIGIN) return json({ error: 'forbidden' }, 403);
  const body = await request.json().catch(() => null);
  const req = unseal('consent', body?.req);
  if (!req) return json({ error: 'expired', message: 'הבקשה פגה. חזרו ל-Claude ונסו להתחבר שוב.' }, 400);
  if (body.deny) return json({ redirect: withParams(req.r, { error: 'access_denied', state: req.s }) });

  const cfg = firebaseCfg();
  let fb, user;
  try {
    fb = await exchangeRefreshToken(cfg, String(body.refreshToken || ''));
    user = await lookupUser(cfg, fb.idToken);
  } catch (err) {
    if (err instanceof AuthError) return json({ error: 'signin', message: 'ההתחברות לא תקפה. התחברו שוב ונסו שוב.' }, 401);
    throw err;
  }
  if (user.uid !== fb.uid) return json({ error: 'signin', message: 'ההתחברות לא תקפה.' }, 401);
  if (!allowedEmails().includes(user.email) || !user.emailVerified) {
    return json({ error: 'not_allowed', message: `החשבון ${user.email || ''} לא מורשה לחבר את Claude.` }, 403);
  }
  const s = { idToken: fb.idToken, projectId: cfg.projectId };
  const grantId = await createGrant(s, user.uid, req.n);
  const code = seal('code', {
    u: user.uid, g: grantId, f: fb.refreshToken, cc: req.cc, r: req.r, c: req.c, exp: Date.now() + CODE_TTL_MS,
  });
  return json({ redirect: withParams(req.r, { code, state: req.s }) });
}

async function issueTokens({ uid, grantId, fb, nonce, clientId }) {
  const exp = Math.min(fb.expiresAt, Date.now() + 3600_000) - 120_000;
  return json({
    access_token: seal('access', { u: uid, g: grantId, t: fb.idToken, exp }),
    token_type: 'Bearer',
    expires_in: Math.floor((exp - Date.now()) / 1000),
    refresh_token: seal('refresh', { u: uid, g: grantId, f: fb.refreshToken, n: nonce, c: clientId }),
    scope: SCOPE,
  });
}

async function readForm(request) {
  const type = request.headers.get('content-type') || '';
  if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(await request.text()));
  if (type.includes('application/json')) return (await request.json().catch(() => null)) || {};
  return null;
}

export async function token(request) {
  const p = await readForm(request);
  if (!p) return oauthError('invalid_request', 'Use application/x-www-form-urlencoded', 415);
  const cfg = firebaseCfg();
  if (!clientOf(p.client_id)) return oauthError('invalid_client', 'Unknown client', 401);

  try {
    if (p.grant_type === 'authorization_code') {
      const code = unseal('code', p.code);
      if (!code || code.c !== p.client_id) return oauthError('invalid_grant', 'Invalid or expired code');
      if (p.redirect_uri && p.redirect_uri !== code.r) return oauthError('invalid_grant', 'redirect_uri mismatch');
      if (!pkceMatches(p.code_verifier, code.cc)) return oauthError('invalid_grant', 'PKCE verification failed');
      const fb = await exchangeRefreshToken(cfg, code.f);
      const nonce = await activateGrant({ idToken: fb.idToken, projectId: cfg.projectId }, code.u, code.g);
      if (!nonce) return oauthError('invalid_grant', 'Code already used');
      return issueTokens({ uid: code.u, grantId: code.g, fb, nonce, clientId: p.client_id });
    }
    if (p.grant_type === 'refresh_token') {
      const rt = unseal('refresh', p.refresh_token);
      if (!rt || rt.c !== p.client_id) return oauthError('invalid_grant', 'Invalid refresh token');
      const fb = await exchangeRefreshToken(cfg, rt.f);
      if (fb.uid !== rt.u) return oauthError('invalid_grant', 'Invalid refresh token');
      const nonce = await rotateGrant({ idToken: fb.idToken, projectId: cfg.projectId }, rt.u, rt.g, rt.n);
      if (!nonce) return oauthError('invalid_grant', 'Disconnected or already used');
      return issueTokens({ uid: rt.u, grantId: rt.g, fb, nonce, clientId: p.client_id });
    }
    return oauthError('unsupported_grant_type', `grant_type ${p.grant_type || '(none)'}`);
  } catch (err) {
    if (err instanceof AuthError) return oauthError('invalid_grant', 'Sign-in expired. Reconnect.');
    throw err;
  }
}

async function handle(request) {
  const route = new URL(request.url).searchParams.get('route');
  try {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { Allow: 'GET, POST, OPTIONS' } });
    if (request.method === 'GET') {
      if (route === 'prm') return protectedResource();
      if (route === 'asm') return authServer();
      if (route === 'authorize') return authorize(request);
    }
    if (request.method === 'POST') {
      if (route === 'register') return await register(request);
      if (route === 'approve') return await approve(request);
      if (route === 'token') return await token(request);
    }
    return json({ error: 'not_found' }, 404);
  } catch (err) {
    console.error('[oauth] failed', route, err);
    return json({ error: 'server_error', error_description: 'Something failed. Try again.' }, 500);
  }
}

export { handle };
export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
