import { corsJson, preflight } from '#lib/server/cors.js';
import { authorizationServerMetadata } from '#lib/server/oauth.js';
import type { RequestHandler } from './$types';

/** OAuth authorization server metadata (RFC 8414), for MCP clients signing in. */
export const GET: RequestHandler = ({ url }) => corsJson(authorizationServerMetadata(url.origin));

export const OPTIONS = preflight;
