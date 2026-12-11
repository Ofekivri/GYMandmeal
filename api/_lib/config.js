// Settings for the MCP connector (PSY-127). Only MCP_TOKEN_KEY is a secret.
export const ORIGIN = (process.env.MCP_PUBLIC_ORIGIN || 'https://gy-mandmeal.vercel.app').replace(/\/$/, '');
export const MCP_URL = `${ORIGIN}/mcp`;
export const PRM_URL = `${ORIGIN}/.well-known/oauth-protected-resource`;
// Authorization codes go only here (Claude's hosted surfaces: web, desktop, mobile).
export const REDIRECT_URIS = (process.env.MCP_REDIRECT_URIS || 'https://claude.ai/api/mcp/auth_callback').split(',').map(s => s.trim()).filter(Boolean);
// Who may connect. Empty = nobody (fails closed).
export const allowedEmails = () => (process.env.MCP_ALLOWED_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
// The app's public web config (the same values the app is built with).
export const firebaseCfg = () => ({ apiKey: process.env.VITE_FIREBASE_API_KEY, projectId: process.env.VITE_FIREBASE_PROJECT_ID });
export const SCOPE = 'training';
