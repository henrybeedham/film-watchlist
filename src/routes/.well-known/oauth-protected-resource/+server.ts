import { corsJson, preflight } from '#lib/server/cors.js';
import { protectedResourceMetadata } from '#lib/server/oauth.js';
import type { RequestHandler } from './$types';

/** OAuth protected resource metadata for the MCP server (RFC 9728). */
export const GET: RequestHandler = ({ url }) => corsJson(protectedResourceMetadata(url.origin));

export const OPTIONS = preflight;
