/**
 * Open CORS for the MCP endpoint, the OAuth endpoints and the discovery documents, which MCP clients
 * running in a browser call from their own origin. None of them read cookies (hooks.server.ts doesn't
 * even look up a session for them), so this lets nothing else through.
 */
export const CORS_HEADERS = {
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET, POST, OPTIONS',
	'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
	'access-control-expose-headers': 'www-authenticate',
	'access-control-max-age': '86400'
};

export function corsJson(body: unknown, init: ResponseInit = {}) {
	return Response.json(body, { ...init, headers: { ...CORS_HEADERS, ...init.headers } });
}

export const preflight = () => new Response(null, { status: 204, headers: CORS_HEADERS });
