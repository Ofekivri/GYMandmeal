// The MCP endpoint for the Claude.ai connector (PSY-127): /mcp, Streamable
// HTTP, stateless (a fresh server per request, JSON responses). Every call
// needs an access token from api/oauth.js; it carries the user's own Firebase
// ID token, and the connection (grant) must still exist.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { PRM_URL, SCOPE, firebaseCfg } from './_lib/config.js';
import { unseal } from './_lib/seal.js';
import { grantActive } from './_lib/grants.js';
import { FirestoreError } from './_lib/firestore.js';
import { registerTools } from './_lib/tools.js';

// 401 makes Claude refresh the token, or start sign-in again.
const unauthorized = (error, description) => new Response(JSON.stringify({ error, error_description: description }), {
  status: 401,
  headers: {
    'Content-Type': 'application/json',
    'WWW-Authenticate': `Bearer resource_metadata="${PRM_URL}", scope="${SCOPE}"${error ? `, error="${error}", error_description="${description}"` : ''}`,
  },
});

async function handle(request) {
  const auth = request.headers.get('authorization') || '';
  const raw = auth.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!raw) return unauthorized(null, null);
  const t = unseal('access', raw);
  if (!t) return unauthorized('invalid_token', 'Expired or invalid token');
  const s = { idToken: t.t, projectId: firebaseCfg().projectId, uid: t.u };
  try {
    if (!(await grantActive(s, t.u, t.g))) return unauthorized('invalid_token', 'Disconnected');
  } catch (err) {
    if (err instanceof FirestoreError && (err.status === 'UNAUTHENTICATED' || err.status === 'PERMISSION_DENIED')) {
      return unauthorized('invalid_token', 'Sign-in expired');
    }
    throw err;
  }

  const server = new McpServer({ name: 'gymandmeal', title: 'GYMandmeal', version: '1.0.0' }, {
    instructions: 'The user\'s own workouts and training plan in the GYMandmeal app (Hebrew). Dates are YYYY-MM-DD, Israel time, weeks start on Sunday. Use get_training first to see the workout library and the plan; log_workout and add_to_plan take a workout name from the library; save_workout creates one. The admin can also work on another trainee: list_trainees, then pass trainee to the other tools.',
  });
  registerTools(server, s);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

async function safe(request) {
  try {
    return await handle(request);
  } catch (err) {
    console.error('[mcp] failed', err);
    return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

export const GET = safe;
export const POST = safe;
export const DELETE = safe;
