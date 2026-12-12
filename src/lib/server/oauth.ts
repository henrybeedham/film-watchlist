/**
 * OAuth 2.1 for the MCP server, as the MCP specification describes it, so any MCP client that
 * signs in through a browser can connect: Claude, ChatGPT, Codex, Cursor and so on. Clients that
 * take a header can skip this and use a token made in Settings.
 *
 * - Discovery: /.well-known/oauth-protected-resource (RFC 9728) names this site as the
 *   authorization server, and /.well-known/oauth-authorization-server (RFC 8414) lists the
 *   endpoints below.
 * - Registration (RFC 7591), /oauth/register: nothing is stored. The client id is the client's
 *   name and redirect addresses, signed, so any id this site gave out can be checked.
 * - Authorisation, /oauth/authorize: you sign in and allow the app. PKCE with S256 is required.
 *   The code is signed too, names who allowed it, lives five minutes and works once.
 * - Token, /oauth/token: the code becomes an ordinary API token for that person, named after the
 *   app, which doesn't expire and is disconnected in Settings like any other.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AUTH_SECRET } from './config';
import { createApiToken } from './api-tokens';
import { userExists } from './site';

const CODE_TTL = 5 * 60 * 1000;
export const SCOPE = 'watchlist';

/* --------------------------------------------------------------- signing */

const mac = (value: string) =>
	createHmac('sha256', AUTH_SECRET).update(`mcp-oauth:${value}`).digest('base64url');

/** `value` (base64url, so it has no dots) with a signature after it. */
const sign = (value: string) => `${value}.${mac(value)}`;

function unsign(signed: string): string | null {
	const dot = signed.lastIndexOf('.');
	if (dot < 1) return null;
	const value = signed.slice(0, dot);
	const given = Buffer.from(signed.slice(dot + 1));
	const wanted = Buffer.from(mac(value));
	return given.length === wanted.length && timingSafeEqual(given, wanted) ? value : null;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function decode<T>(value: string): T | null {
	try {
		return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
	} catch {
		return null;
	}
}

/* ------------------------------------------------------------- discovery */

/** Discovery documents, absolute to the address the client used. */
export function authorizationServerMetadata(origin: string) {
	return {
		issuer: origin,
		authorization_endpoint: `${origin}/oauth/authorize`,
		token_endpoint: `${origin}/oauth/token`,
		registration_endpoint: `${origin}/oauth/register`,
		response_types_supported: ['code'],
		response_modes_supported: ['query'],
		grant_types_supported: ['authorization_code'],
		code_challenge_methods_supported: ['S256'],
		token_endpoint_auth_methods_supported: ['none'],
		scopes_supported: [SCOPE]
	};
}

export function protectedResourceMetadata(origin: string) {
	return {
		resource: `${origin}/mcp`,
		authorization_servers: [origin],
		bearer_methods_supported: ['header'],
		scopes_supported: [SCOPE],
		resource_name: 'Watchlist'
	};
}

/* --------------------------------------------------------------- clients */

export interface Client {
	/** The app's name, shown when you're asked to allow it. */
	name: string;
	redirectUris: string[];
}

const isLoopback = (host: string) =>
	host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

/**
 * Redirect addresses an app may use: https anywhere, http only on this computer (apps like Claude
 * Code and Codex listen on a local port), or an app's own scheme (cursor://…). Never script or
 * data addresses.
 */
function allowedRedirect(value: string) {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.hash) return false;
	if (url.protocol === 'https:') return true;
	if (url.protocol === 'http:') return isLoopback(url.hostname);
	return (
		/^[a-z][a-z0-9+.-]*:$/.test(url.protocol) &&
		!/^(javascript|data|vbscript|file|blob):$/.test(url.protocol)
	);
}

type Result = { ok: true; body: Record<string, unknown> } | { ok: false; error: string };

export function registerClient(raw: unknown): Result {
	const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
	const uris = Array.isArray(body.redirect_uris)
		? body.redirect_uris.filter((u): u is string => typeof u === 'string')
		: [];
	if (!uris.length || uris.length > 10) {
		return { ok: false, error: 'Give between one and ten redirect_uris.' };
	}
	const bad = uris.find((uri) => uri.length > 500 || !allowedRedirect(uri));
	if (bad) return { ok: false, error: `This redirect address isn’t allowed: ${bad}` };
	const method = body.token_endpoint_auth_method;
	if (method !== undefined && method !== 'none') {
		return {
			ok: false,
			error: 'Only public clients (token_endpoint_auth_method “none”) are supported.'
		};
	}
	const name =
		(typeof body.client_name === 'string' ? body.client_name : '')
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u001f\u007f]/g, '')
			.trim()
			.slice(0, 80) || 'An MCP app';
	const client: Client = { name, redirectUris: uris };
	return {
		ok: true,
		body: {
			client_id: `mcp_${sign(encode(client))}`,
			client_id_issued_at: Math.floor(Date.now() / 1000),
			client_name: name,
			redirect_uris: uris,
			grant_types: ['authorization_code'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			scope: SCOPE
		}
	};
}

export function readClient(clientId: string | null): Client | null {
	if (!clientId?.startsWith('mcp_') || clientId.length > 8000) return null;
	const value = unsign(clientId.slice(4));
	const client = value ? decode<Client>(value) : null;
	return client && typeof client.name === 'string' && Array.isArray(client.redirectUris)
		? client
		: null;
}

/**
 * Whether the client registered this redirect address. For loopback addresses the port may differ
 * (RFC 8252 §7.3), since a desktop app picks a free port each time.
 */
export function matchesRedirect(client: Client, redirectUri: string) {
	if (client.redirectUris.includes(redirectUri)) return true;
	let wanted: URL;
	try {
		wanted = new URL(redirectUri);
	} catch {
		return false;
	}
	if (wanted.protocol !== 'http:' || !isLoopback(wanted.hostname)) return false;
	return client.redirectUris.some((uri) => {
		try {
			const known = new URL(uri);
			return (
				known.protocol === 'http:' &&
				known.hostname === wanted.hostname &&
				known.pathname === wanted.pathname
			);
		} catch {
			return false;
		}
	});
}

/* ----------------------------------------------------------------- codes */

interface CodePayload {
	/** Client id, redirect address and PKCE challenge, checked when it's exchanged. */
	c: string;
	r: string;
	p: string;
	/** The app's name, for the token. */
	n: string;
	/** Who allowed it: the token acts as them. */
	u: string;
	/** Expiry, ms. */
	e: number;
	/** A one-off id, so it can only be used once. */
	j: string;
}

/** Codes already exchanged, until they'd have expired anyway. One process, so memory is enough. */
const used = new Map<string, number>();

function claim(id: string, until: number) {
	const t = Date.now();
	for (const [key, expires] of used) if (expires < t) used.delete(key);
	if (used.has(id)) return false;
	used.set(id, until);
	return true;
}

export function issueCode(
	clientId: string,
	client: Client,
	redirectUri: string,
	challenge: string,
	userId: string
) {
	const payload: CodePayload = {
		c: clientId,
		r: redirectUri,
		p: challenge,
		n: client.name,
		u: userId,
		e: Date.now() + CODE_TTL,
		j: randomBytes(12).toString('base64url')
	};
	return sign(encode(payload));
}

type TokenResult =
	{ ok: true; body: Record<string, unknown> } | { ok: false; error: string; description: string };

/** Exchanges an authorisation code for an access token (an API token for whoever allowed it). */
export function exchangeCode(params: URLSearchParams): TokenResult {
	const fail = (error: string, description: string): TokenResult => ({
		ok: false,
		error,
		description
	});
	if (params.get('grant_type') !== 'authorization_code') {
		return fail('unsupported_grant_type', 'Only authorization_code is supported.');
	}
	const value = unsign(params.get('code') ?? '');
	const code = value ? decode<CodePayload>(value) : null;
	if (!code || typeof code.e !== 'number' || code.e < Date.now()) {
		return fail('invalid_grant', 'The code is wrong or has expired.');
	}
	const clientId = params.get('client_id');
	if (clientId && clientId !== code.c) {
		return fail('invalid_grant', 'The code is for another client.');
	}
	if ((params.get('redirect_uri') ?? code.r) !== code.r) {
		return fail('invalid_grant', 'The redirect address doesn’t match.');
	}
	const verifier = params.get('code_verifier') ?? '';
	if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
		return fail('invalid_request', 'A PKCE code_verifier is required.');
	}
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	if (challenge !== code.p) return fail('invalid_grant', 'The code_verifier doesn’t match.');
	if (!userExists(code.u)) return fail('invalid_grant', 'That account no longer exists.');
	if (!claim(code.j, code.e + 60_000)) {
		return fail('invalid_grant', 'The code has already been used.');
	}
	const date = new Date().toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'Europe/London'
	});
	const token = createApiToken(code.u, `${code.n} (connected ${date})`);
	return { ok: true, body: { access_token: token, token_type: 'Bearer', scope: SCOPE } };
}
