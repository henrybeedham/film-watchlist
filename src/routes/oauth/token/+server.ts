import { corsJson, preflight } from '#lib/server/cors.js';
import { exchangeCode } from '#lib/server/oauth.js';
import { hit } from '#lib/server/rate-limit.js';
import type { RequestHandler } from './$types';

/** The OAuth token endpoint: an authorisation code (with its PKCE verifier) for an access token. */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	if (!hit(`oauth-token:${getClientAddress()}`, 30, 10 * 60)) {
		return corsJson({ error: 'slow_down' }, { status: 429 });
	}
	let params: URLSearchParams;
	if ((request.headers.get('content-type') ?? '').includes('application/json')) {
		const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
		params = new URLSearchParams(
			Object.entries(body && typeof body === 'object' ? body : {}).map(([key, value]) => [
				key,
				String(value)
			])
		);
	} else {
		params = new URLSearchParams(await request.text());
	}
	const result = exchangeCode(params);
	const headers = { 'cache-control': 'no-store' };
	if (!result.ok) {
		return corsJson(
			{ error: result.error, error_description: result.description },
			{ status: 400, headers }
		);
	}
	return corsJson(result.body, { headers });
};

export const OPTIONS = preflight;
