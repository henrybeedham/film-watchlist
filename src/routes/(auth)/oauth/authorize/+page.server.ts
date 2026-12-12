import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { issueCode, matchesRedirect, readClient } from '#lib/server/oauth.js';

/** The request's OAuth parameters, checked. An unknown app or address is shown, never redirected to. */
function check(params: URLSearchParams) {
	const clientId = params.get('client_id');
	const client = readClient(clientId);
	if (!client || !clientId) {
		return {
			ok: false as const,
			problem: 'This app isn’t registered here. Try connecting it again.'
		};
	}
	const redirectUri = params.get('redirect_uri') ?? client.redirectUris[0] ?? '';
	if (!matchesRedirect(client, redirectUri)) {
		return {
			ok: false as const,
			problem: 'This app asked to return somewhere it didn’t register.'
		};
	}
	const back = (error: string, description: string) => {
		const url = new URL(redirectUri);
		url.searchParams.set('error', error);
		url.searchParams.set('error_description', description);
		const state = params.get('state');
		if (state) url.searchParams.set('state', state);
		return url.href;
	};
	if (params.get('response_type') !== 'code') {
		return {
			ok: false as const,
			back: back('unsupported_response_type', 'Use response_type=code.')
		};
	}
	const challenge = params.get('code_challenge') ?? '';
	if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
		return { ok: false as const, back: back('invalid_request', 'PKCE with S256 is required.') };
	}
	return { ok: true as const, clientId, client, redirectUri, challenge, back };
}

export const load: PageServerLoad = ({ locals, url }) => {
	const request = check(url.searchParams);
	if (!request.ok) {
		// Back to the app, at an address it registered (checked above), so it may be another site.
		if ('back' in request && request.back) redirect(303, request.back, { external: true });
		return { problem: request.problem ?? 'Something is wrong with this request.' };
	}
	if (!locals.user) {
		redirect(303, `/signin?next=${encodeURIComponent(url.pathname + url.search)}`);
	}
	return {
		problem: null,
		app: request.client.name,
		returnsTo: new URL(request.redirectUri).host || request.redirectUri,
		account: { name: locals.user.name, email: locals.user.email },
		params: Object.fromEntries(url.searchParams)
	};
};

export const actions: Actions = {
	default: async ({ request, locals, url }) => {
		if (!locals.user) return fail(401, { problem: 'Sign in again, then connect the app.' });
		const data = await request.formData();
		const params = new URLSearchParams();
		for (const [key, value] of data) if (typeof value === 'string') params.set(key, value);
		const checked = check(params);
		if (!checked.ok) return fail(400, { problem: checked.problem ?? 'This request isn’t valid.' });

		// Sent back to the app by the page, not by a redirect: the CSP's form-action 'self' also
		// covers where a form's response redirects to.
		if (data.get('decision') !== 'allow') {
			return { location: checked.back('access_denied', 'You chose not to connect the app.') };
		}
		const back = new URL(checked.redirectUri);
		back.searchParams.set(
			'code',
			issueCode(
				checked.clientId,
				checked.client,
				checked.redirectUri,
				checked.challenge,
				locals.user.id
			)
		);
		const state = params.get('state');
		if (state) back.searchParams.set('state', state);
		back.searchParams.set('iss', url.origin);
		return { location: back.href };
	}
};
