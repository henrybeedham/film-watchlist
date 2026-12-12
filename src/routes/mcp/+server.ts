import { verifyApiToken } from '#lib/server/api-tokens.js';
import { CORS_HEADERS, corsJson, preflight } from '#lib/server/cors.js';
import { handleMcp } from '#lib/server/mcp.js';
import { SCOPE } from '#lib/server/oauth.js';
import { hit } from '#lib/server/rate-limit.js';
import type { RequestHandler } from './$types';

/** A 401 that tells MCP clients where to sign in (RFC 9728). */
function unauthorised(origin: string, message: string) {
	return corsJson(
		{ error: 'invalid_token', error_description: message },
		{
			status: 401,
			headers: {
				'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`
			}
		}
	);
}

/** The MCP server's endpoint (mcp.ts): JSON-RPC over POST, with a bearer token. */
export const POST: RequestHandler = async ({ request, url, getClientAddress }) => {
	const header = request.headers.get('authorization') ?? '';
	const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? '';
	const user = token ? verifyApiToken(token) : null;
	if (!user) {
		if (token && !hit(`mcp-token:${getClientAddress()}`, 20, 10 * 60)) {
			return corsJson(
				{ error: 'slow_down', error_description: 'Too many wrong tokens. Wait a few minutes.' },
				{ status: 429 }
			);
		}
		return unauthorised(
			url.origin,
			token
				? 'The token is wrong or has been disconnected.'
				: 'Sign in, or send a token made in Settings.'
		);
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return corsJson(
			{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
			{ status: 400 }
		);
	}
	const reply = await handleMcp(body, { user, origin: url.origin });
	if (reply === null) return new Response(null, { status: 202, headers: CORS_HEADERS });
	return corsJson(reply, { headers: { 'cache-control': 'no-store' } });
};

/** No server-sent stream and no sessions: there's nothing for the server to push. */
const notAllowed: RequestHandler = () =>
	new Response('Use POST.', { status: 405, headers: { ...CORS_HEADERS, allow: 'POST, OPTIONS' } });

export const GET = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = preflight;
