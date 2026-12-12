/**
 * The site's MCP server (Model Context Protocol), at /mcp, so AI assistants that speak MCP (Claude,
 * ChatGPT, Codex, Cursor and others) can look through someone's lists, add titles, tick them off and
 * pick something for tonight. The tools are in mcp-tools.ts.
 *
 * It uses the Streamable HTTP transport without sessions or streaming: each POST carries one
 * JSON-RPC message (or a batch, for older clients) and gets a JSON reply. There's nothing for the
 * server to push, so GET (the optional event stream) answers 405, as the specification allows.
 *
 * Every request needs `Authorization: Bearer wl_…`: a token made in Settings, or one an app was
 * given by signing in through OAuth (oauth.ts). It acts as the person it belongs to. A request
 * without one gets a 401 pointing at the OAuth discovery document, which is how clients know to
 * sign in.
 */
import { version } from '$app/env';
import { TOOLS, ToolError, type ToolContext } from './mcp-tools';

/** Newest first. A client asking for one of these gets it; otherwise the newest. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

interface Message {
	jsonrpc?: unknown;
	id?: string | number | null;
	method?: unknown;
	params?: Record<string, unknown>;
}

type Reply = Record<string, unknown>;

const result = (id: Message['id'], value: unknown): Reply => ({
	jsonrpc: '2.0',
	id,
	result: value
});
const failure = (id: Message['id'], code: number, message: string): Reply => ({
	jsonrpc: '2.0',
	id: id ?? null,
	error: { code, message }
});

/** What the server tells the model about the app. */
function instructions(context: ToolContext) {
	return [
		`This is Watchlist, a shared list of the films and series people keep telling ${context.user.name} to watch. You're acting as ${context.user.name}, on the lists they belong to.`,
		'Someone can belong to several lists, some shared with other people. Tools that take a list use the one they last had open unless you name another (by id or name).',
		'Each title is to watch, coming soon (not yet released in the UK, so it waits on its own shelf) or watched. Titles are matched to TMDB for posters, details and where to stream; "mentions" counts how many times it was suggested, and suggesting it again adds one. Watching something can add a diary entry with a date, a rating in half stars from 0.5 to 5 and a short review.',
		'Dates are YYYY-MM-DD, in UK time. Streaming availability is for the UK.',
		'Nothing here deletes anything: removing titles, lists or diary entries is done in the app.',
		'get_overview is a good place to start.'
	].join('\n\n');
}

async function callTool(id: Message['id'], params: Message['params'], context: ToolContext) {
	const name = params?.name;
	const tool = TOOLS.find((item) => item.name === name);
	if (!tool) return failure(id, -32602, `Unknown tool: ${String(name)}`);
	const args = (
		params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
			? params.arguments
			: {}
	) as Record<string, unknown>;
	try {
		const value = await tool.run(args, context);
		const structured = value && typeof value === 'object' && !Array.isArray(value);
		return result(id, {
			content: [{ type: 'text', text: JSON.stringify(value ?? { ok: true }, null, 2) }],
			// Newer clients read this directly; it must be an object, so lists are only in the text.
			...(structured ? { structuredContent: value } : {}),
			isError: false
		});
	} catch (error) {
		// A tool's own errors go back to the model, which can correct itself; others are logged.
		if (!(error instanceof ToolError)) console.error(`[mcp] ${tool.name} failed`, error);
		const message =
			error instanceof ToolError ? error.message : 'Something went wrong running this tool.';
		return result(id, { content: [{ type: 'text', text: message }], isError: true });
	}
}

/** Handles one JSON-RPC message. Notifications (no id) get no reply. */
async function handle(message: Message, context: ToolContext): Promise<Reply | null> {
	if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
		return failure(null, -32600, 'Invalid request');
	}
	const { id, method, params } = message;
	const notification = id === undefined;
	if (typeof method !== 'string') {
		return notification ? null : failure(id, -32600, 'Invalid request');
	}
	if (notification) return null;

	switch (method) {
		case 'initialize': {
			const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
			return result(id, {
				protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: 'watchlist', title: 'Watchlist', version },
				instructions: instructions(context)
			});
		}
		case 'ping':
			return result(id, {});
		case 'tools/list':
			return result(id, {
				tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
					name,
					title,
					description,
					inputSchema,
					annotations: { title, ...annotations }
				}))
			});
		case 'tools/call':
			return callTool(id, params, context);
		// Nothing offered, but some clients ask anyway.
		case 'resources/list':
			return result(id, { resources: [] });
		case 'resources/templates/list':
			return result(id, { resourceTemplates: [] });
		case 'prompts/list':
			return result(id, { prompts: [] });
		default:
			return failure(id, -32601, `Method not found: ${method}`);
	}
}

/** The body of a POST: one message or a batch. Returns the reply, or null for 202 Accepted. */
export async function handleMcp(body: unknown, context: ToolContext): Promise<unknown> {
	if (Array.isArray(body)) {
		if (!body.length) return failure(null, -32600, 'Empty batch');
		if (body.length > 50) return failure(null, -32600, 'Batch too large');
		const replies = (
			await Promise.all(body.map((message) => handle(message as Message, context)))
		).filter((reply) => reply !== null);
		return replies.length ? replies : null;
	}
	return handle(body as Message, context);
}
