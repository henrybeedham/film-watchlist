/**
 * Tokens for apps that use the MCP server (mcp.ts) on someone's behalf. Each belongs to one person
 * and acts as them, on their lists only. A token is made by hand in Settings or by an app signing in
 * through OAuth (oauth.ts). It's shown once when it's made; only its SHA-256 hash is stored.
 * Deleting an account deletes its tokens.
 */
import { createHash, randomBytes } from 'node:crypto';
import { all, get, now, run } from './db';

export interface ApiToken {
	id: number;
	name: string;
	createdAt: string;
	lastUsedAt: string | null;
}

const PREFIX = 'wl_';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function listApiTokens(userId: string): ApiToken[] {
	return all<ApiToken>(
		`SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens
		 WHERE user_id = ? ORDER BY created_at DESC, id DESC`,
		userId
	);
}

/** Makes a token and returns it in full. This is the only time it can be seen. */
export function createApiToken(userId: string, name: string): string {
	const token = PREFIX + randomBytes(32).toString('base64url');
	run('INSERT INTO api_tokens (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)', [
		userId,
		name.trim().slice(0, 100) || 'MCP',
		hash(token),
		now()
	]);
	return token;
}

export function revokeApiToken(userId: string, id: number) {
	run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', [id, userId]);
}

/** Who the token belongs to, if it's valid, noting when it was used. */
export function verifyApiToken(token: string): { id: string; name: string } | null {
	if (!token.startsWith(PREFIX) || token.length > 200) return null;
	const row = get<{ tokenId: number; id: string; name: string }>(
		`SELECT t.id AS tokenId, u.id, u.name FROM api_tokens t JOIN "user" u ON u.id = t.user_id
		 WHERE t.token_hash = ?`,
		hash(token)
	);
	if (!row) return null;
	run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [now(), row.tokenId]);
	return { id: row.id, name: row.name };
}
