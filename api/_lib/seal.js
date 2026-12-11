// Sealed tokens for the MCP connector (PSY-127). Codes, access and refresh
// tokens are encrypted (AES-256-GCM), so nothing is stored on the server and
// Claude can't read or change what's inside. The key is MCP_TOKEN_KEY (32
// bytes, base64), set in Vercel by Ofek; rotating it signs everyone out.
import { createCipheriv, createDecipheriv, createHmac, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

function keys() {
  const raw = Buffer.from(process.env.MCP_TOKEN_KEY || '', 'base64');
  if (raw.length !== 32) throw new Error('MCP_TOKEN_KEY must be 32 bytes, base64');
  const derive = info => Buffer.from(hkdfSync('sha256', raw, Buffer.alloc(0), info, 32));
  return { enc: derive('gym-mcp-enc-v1'), mac: derive('gym-mcp-mac-v1') };
}

const b64url = buf => Buffer.from(buf).toString('base64url');

// purpose ("code", "access", "refresh", "consent") is bound in, so a token
// of one kind is never accepted as another.
export function seal(purpose, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys().enc, iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return b64url(Buffer.concat([iv, cipher.getAuthTag(), body]));
}

// The payload, or null when it's not a valid token of that purpose or has
// expired (payload.exp, ms).
export function unseal(purpose, token) {
  try {
    const buf = Buffer.from(String(token || ''), 'base64url');
    if (buf.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', keys().enc, buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(buf.subarray(12, 28));
    const payload = JSON.parse(Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// Signed, readable values (the client_id from registration).
export function sign(purpose, payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac('sha256', keys().mac).update(`${purpose}.${body}`).digest())}`;
}
export function verify(purpose, value) {
  const [body, sig] = String(value || '').split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', keys().mac).update(`${purpose}.${body}`).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
}

// PKCE S256: base64url(sha256(verifier)) === challenge.
export const pkceMatches = (verifier, challenge) =>
  typeof verifier === 'string' && /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)
  && b64url(createHash('sha256').update(verifier).digest()) === challenge;

export const randomId = (bytes = 16) => b64url(randomBytes(bytes));
