/**
 * The tools the MCP server (mcp.ts) offers. Each acts as the person the token belongs to, on the
 * lists they belong to, with the same rules as the app's own forms (item-actions.ts and the title
 * and list pages): only a list's owner can rename it, duplicates are spotted the same way, and so on.
 *
 * Nothing here deletes: removing titles, lists, diary entries or people stays in the app, where it
 * asks first. Invites and share links stay there too, since they let other people in.
 */
import {
	addDiary,
	addItems,
	bumpMentions,
	existingKeys,
	findOnListByTmdb,
	getItem,
	listItems,
	markUnwatched,
	markWatched,
	setMatch,
	updateItem,
	type ItemEdit,
	type NewItem
} from './items';
import { createList, getList, members, renameList, roleIn, userLists } from './lists';
import { currentListId, getPrefs } from './prefs';
import { kickEnrichment } from './enrich';
import { ensureDetails, fetchDetails, search, TMDB_ENABLED } from './tmdb';
import { REGION } from './config';
import { titleKey } from '#lib/notes-parser.js';
import { todayIso } from '#lib/format.js';
import type { DiaryEntry, Item, MediaType, Provider } from '#lib/types.js';

/** A problem with the arguments or the request, reported to the model as a tool error. */
export class ToolError extends Error {}

export interface ToolContext {
	/** Who the token belongs to: every tool acts as them. */
	user: { id: string; name: string };
	/** The site's public address, for links. */
	origin: string;
}

type Args = Record<string, unknown>;

interface JsonSchema {
	type: 'object';
	properties: Record<string, unknown>;
	required?: string[];
	additionalProperties?: boolean;
}

export interface Tool {
	name: string;
	title: string;
	description: string;
	inputSchema: JsonSchema;
	annotations: {
		readOnlyHint: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
	run: (args: Args, context: ToolContext) => unknown;
}

/* ------------------------------------------------------------------ arguments */

function text(args: Args, key: string, max = 2000): string | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'string') throw new ToolError(`“${key}” should be text.`);
	return value.trim().slice(0, max);
}

function requiredText(args: Args, key: string, max = 2000): string {
	const value = text(args, key, max);
	if (!value) throw new ToolError(`“${key}” is required.`);
	return value;
}

/** For fields that can be cleared: undefined when not given, null when null or empty. */
function clearable(args: Args, key: string, max = 2000): string | null | undefined {
	if (!(key in args)) return undefined;
	return text(args, key, max) || null;
}

function integer(args: Args, key: string): number | undefined {
	const value = args[key];
	if (value === undefined || value === null || value === '') return undefined;
	const n = Number(value);
	if (!Number.isSafeInteger(n)) throw new ToolError(`“${key}” should be a whole number.`);
	return n;
}

function requiredInteger(args: Args, key: string): number {
	const n = integer(args, key);
	if (n === undefined) throw new ToolError(`“${key}” is required.`);
	return n;
}

function bool(args: Args, key: string): boolean | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'boolean') throw new ToolError(`“${key}” should be true or false.`);
	return value;
}

function day(args: Args, key: string): string | undefined {
	const value = text(args, key, 10);
	if (!value) return undefined;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
		throw new ToolError(`“${key}” should be a date, YYYY-MM-DD.`);
	}
	return value;
}

function oneOf<T extends string>(args: Args, key: string, options: readonly T[]): T | undefined {
	const value = text(args, key, 40);
	if (!value) return undefined;
	if (!(options as readonly string[]).includes(value)) {
		throw new ToolError(`“${key}” should be one of: ${options.join(', ')}.`);
	}
	return value as T;
}

const KINDS = ['film', 'series'] as const;
type Kind = (typeof KINDS)[number];
const toMediaType = (kind: Kind | undefined): MediaType | undefined =>
	kind === 'film' ? 'movie' : kind === 'series' ? 'tv' : undefined;
const toKind = (type: MediaType | null | undefined): Kind | null =>
	type === 'movie' ? 'film' : type === 'tv' ? 'series' : null;

/** Half stars, 0.5 to 5, stored as 1 to 10. */
function rating(args: Args, key: string): number | null {
	const value = args[key];
	if (value === undefined || value === null || value === '') return null;
	const stars = Number(value);
	if (!Number.isFinite(stars) || stars < 0.5 || stars > 5 || !Number.isInteger(stars * 2)) {
		throw new ToolError(`“${key}” should be from 0.5 to 5 stars, in halves.`);
	}
	return stars * 2;
}

/** A list the person belongs to, by id or name; their current list when none is given. */
function findList(args: Args, context: ToolContext, key = 'list') {
	const lists = userLists(context.user.id);
	const value = args[key];
	if (value === undefined || value === null || value === '') {
		const id = currentListId(context.user.id, getPrefs(context.user.id));
		const list = lists.find((l) => l.id === id);
		if (!list) throw new ToolError('You have no lists yet. Make one with create_list.');
		return list;
	}
	if (typeof value !== 'number' && typeof value !== 'string') {
		throw new ToolError(`“${key}” should be a list’s id or name.`);
	}
	const raw = String(value).trim();
	const asId = /^\d+$/.test(raw) ? Number(raw) : null;
	const list =
		lists.find((l) => l.id === asId) ??
		lists.find((l) => l.name.trim().toLowerCase() === raw.toLowerCase());
	if (!list) throw new ToolError(`You’re not on a list “${raw}”. get_overview lists yours.`);
	return list;
}

/** A title on one of the person's lists. */
function findItem(args: Args, context: ToolContext, key = 'item'): Item {
	const id = requiredInteger(args, key);
	const item = getItem(id);
	if (!item || !roleIn(item.listId, context.user.id)) {
		throw new ToolError(`No title ${id} on your lists. Use list_items to find one.`);
	}
	return item;
}

function requireTmdb() {
	if (!TMDB_ENABLED) throw new ToolError('TMDB isn’t set up on this site, so there’s no matching.');
}

const listRef = {
	type: ['integer', 'string'],
	description:
		'The list’s id or name. Leave it out for the list you last had open (get_overview says which).'
};
const itemRef = { type: 'integer', description: 'The title’s id, from list_items.' };
const kindProp = { type: 'string', enum: KINDS, description: 'Film or series.' };

/* ------------------------------------------------------------------ results */

const yearOf = (item: Item) => Number(item.releaseDate?.slice(0, 4)) || item.yearHint || null;

function statusOf(item: Item) {
	if (item.status === 'watched') return 'watched';
	return item.comingSoon ? 'coming_soon' : 'to_watch';
}

/** What a list shows for a title: enough to choose between them. */
function summary(item: Item, context: ToolContext, services: string[]) {
	const d = item.details;
	const streaming = d?.providers?.stream.map((p) => p.name) ?? [];
	return {
		id: item.id,
		title: item.displayTitle,
		...(item.title !== item.displayTitle ? { typedAs: item.title } : {}),
		kind: toKind(item.mediaType),
		year: yearOf(item),
		status: statusOf(item),
		releaseDate: item.releaseDate,
		mentions: item.mentions,
		recommendedBy: item.recommendedBy,
		note: item.note,
		runtimeMinutes: d?.runtime ?? null,
		seasons: d?.seasons ?? null,
		genres: d?.genres ?? [],
		streaming,
		onYourServices: streaming.filter((name) => services.includes(name)),
		matched: item.matchStatus === 'matched' || item.matchStatus === 'guess',
		addedBy: item.addedByName,
		addedOn: item.createdAt.slice(0, 10),
		watchedOn: item.watchedAt,
		url: `${context.origin}/item/${item.id}`
	};
}

function diaryEntry(entry: DiaryEntry, context: ToolContext) {
	return {
		id: entry.id,
		by: entry.userName,
		yours: entry.userId === context.user.id,
		watchedOn: entry.watchedOn,
		stars: entry.rating ? entry.rating / 2 : null,
		review: entry.review
	};
}

const providerNames = (list: Provider[]) =>
	list.map((p) => (p.url ? { name: p.name, url: p.url } : { name: p.name }));

/** Everything about a title. */
function details(item: Item, context: ToolContext, services: string[]) {
	const d = item.details;
	const p = d?.providers;
	return {
		...summary(item, context, services),
		list: { id: item.listId, name: getList(item.listId)?.name ?? '' },
		originalTitle: d?.originalTitle && d.originalTitle !== d.title ? d.originalTitle : null,
		overview: d?.overview ?? null,
		ratings: d?.ratings
			? {
					imdbOutOf10: d.ratings.imdb?.score ?? null,
					rottenTomatoesPercent: d.ratings.tomatoes?.score ?? null,
					tmdbOutOf10: d.ratings.tmdb?.score ?? null
				}
			: null,
		tmdb: item.tmdbId && item.mediaType ? { kind: toKind(item.mediaType), id: item.tmdbId } : null,
		tmdbStatus: d?.status ?? null,
		matchStatus: item.matchStatus,
		releaseDateSetByHand: item.releaseOverride,
		whereToWatch: p
			? {
					region: REGION,
					stream: providerNames(p.stream),
					free: providerNames(p.free),
					rent: providerNames(p.rent),
					buy: providerNames(p.buy),
					moreAt: p.link
				}
			: null,
		diary: item.diary.map((entry) => diaryEntry(entry, context))
	};
}

/* ------------------------------------------------------------------ tools */

const STATUSES = ['to_watch', 'coming_soon', 'watched', 'all'] as const;
const SORTS = ['added', 'mentions', 'title', 'release', 'watched'] as const;

function sortItems(items: Item[], sort: (typeof SORTS)[number]) {
	const by = {
		added: (a: Item, b: Item) => b.createdAt.localeCompare(a.createdAt),
		mentions: (a: Item, b: Item) => b.mentions - a.mentions || by.added(a, b),
		title: (a: Item, b: Item) => a.displayTitle.localeCompare(b.displayTitle),
		release: (a: Item, b: Item) =>
			(a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999') || by.title(a, b),
		watched: (a: Item, b: Item) => (b.watchedAt ?? '').localeCompare(a.watchedAt ?? '')
	};
	return [...items].sort(by[sort]);
}

export const TOOLS: Tool[] = [
	{
		name: 'get_overview',
		title: 'Overview',
		description:
			'Who you’re acting as, the lists they belong to (with how much is on each and who shares it), which list is current, and the streaming services they have.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: { readOnlyHint: true, idempotentHint: true },
		run: (_args, context) => {
			const prefs = getPrefs(context.user.id);
			const current = currentListId(context.user.id, prefs);
			return {
				you: context.user.name,
				currentList: current,
				lists: userLists(context.user.id).map((list) => {
					const items = listItems(list.id);
					const count = (status: string) => items.filter((i) => statusOf(i) === status).length;
					return {
						id: list.id,
						name: list.name,
						yourRole: list.role,
						owner: list.ownerName,
						people: members(list.id).map((m) => m.name),
						toWatch: count('to_watch'),
						comingSoon: count('coming_soon'),
						watched: count('watched'),
						waitingForAMatch: items.filter((i) => i.matchStatus === 'pending').length
					};
				}),
				yourServices: prefs.services,
				tmdb: TMDB_ENABLED,
				region: REGION,
				today: todayIso()
			};
		}
	},
	{
		name: 'list_items',
		title: 'List titles',
		description:
			'The titles on a list, newest first unless sorted otherwise. Filter by status, film or series, genre, who suggested it, words in the title or note, or what’s on your streaming services.',
		inputSchema: {
			type: 'object',
			properties: {
				list: listRef,
				status: {
					type: 'string',
					enum: STATUSES,
					description: 'Default to_watch (released titles not yet watched).'
				},
				kind: kindProp,
				genre: { type: 'string', description: 'A genre, as TMDB names it, e.g. Comedy.' },
				query: {
					type: 'string',
					description: 'Words to look for in the title, note or who suggested it.'
				},
				on_my_services: {
					type: 'boolean',
					description: 'Only titles streaming on a service you have.'
				},
				sort: { type: 'string', enum: SORTS, description: 'Default added (newest first).' },
				limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 100.' },
				offset: { type: 'integer', minimum: 0, description: 'Skip this many, for paging.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, idempotentHint: true },
		run: (args, context) => {
			const list = findList(args, context);
			const status = oneOf(args, 'status', STATUSES) ?? 'to_watch';
			const kind = toMediaType(oneOf(args, 'kind', KINDS));
			const genre = text(args, 'genre', 60)?.toLowerCase();
			const query = text(args, 'query', 200)?.toLowerCase();
			const mine = bool(args, 'on_my_services');
			const services = getPrefs(context.user.id).services;
			const limit = Math.min(500, Math.max(1, integer(args, 'limit') ?? 100));
			const offset = Math.max(0, integer(args, 'offset') ?? 0);

			const matches = listItems(list.id).filter((item) => {
				if (status !== 'all' && statusOf(item) !== status) return false;
				if (kind && item.mediaType !== kind) return false;
				if (genre && !item.details?.genres.some((g) => g.toLowerCase() === genre)) return false;
				if (mine && !item.details?.providers?.stream.some((p) => services.includes(p.name))) {
					return false;
				}
				if (query) {
					const haystack = [item.displayTitle, item.title, item.note, item.recommendedBy]
						.join(' ')
						.toLowerCase();
					if (!haystack.includes(query)) return false;
				}
				return true;
			});
			const sorted = sortItems(
				matches,
				oneOf(args, 'sort', SORTS) ?? (status === 'watched' ? 'watched' : 'added')
			);
			return {
				list: { id: list.id, name: list.name },
				total: sorted.length,
				items: sorted.slice(offset, offset + limit).map((item) => summary(item, context, services))
			};
		}
	},
	{
		name: 'get_item',
		title: 'Title details',
		description:
			'Everything about one title: its synopsis, where to watch it in the UK (stream, free, rent, buy), the note and who suggested it, and everyone’s diary entries for it.',
		inputSchema: {
			type: 'object',
			properties: { item: itemRef },
			required: ['item'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, idempotentHint: true },
		run: async (args, context) => {
			let item = findItem(args, context);
			if (item.mediaType && item.tmdbId && item.matchStatus !== 'pending') {
				await ensureDetails(item.mediaType, item.tmdbId);
				item = getItem(item.id) ?? item;
			}
			return details(item, context, getPrefs(context.user.id).services);
		}
	},
	{
		name: 'get_diary',
		title: 'Watched diary',
		description:
			'Diary entries on a list, newest first: what was watched, when, by whom, with its rating and review.',
		inputSchema: {
			type: 'object',
			properties: {
				list: listRef,
				who: {
					type: 'string',
					enum: ['me', 'everyone'],
					description: 'Only your entries, or everyone’s on the list (default).'
				},
				from: { type: 'string', format: 'date', description: 'On or after this date.' },
				to: { type: 'string', format: 'date', description: 'On or before this date.' },
				limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 100.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, idempotentHint: true },
		run: (args, context) => {
			const list = findList(args, context);
			const onlyMine = oneOf(args, 'who', ['me', 'everyone'] as const) === 'me';
			const from = day(args, 'from');
			const to = day(args, 'to');
			const limit = Math.min(500, Math.max(1, integer(args, 'limit') ?? 100));
			const entries = listItems(list.id)
				.flatMap((item) =>
					item.diary.map((entry) => ({
						date: entry.watchedOn ?? entry.createdAt.slice(0, 10),
						item: { id: item.id, title: item.displayTitle, kind: toKind(item.mediaType) },
						...diaryEntry(entry, context)
					}))
				)
				.filter((e) => (!onlyMine || e.yours) && (!from || e.date >= from) && (!to || e.date <= to))
				.sort((a, b) => b.date.localeCompare(a.date));
			return {
				list: { id: list.id, name: list.name },
				total: entries.length,
				entries: entries.slice(0, limit)
			};
		}
	},
	{
		name: 'pick_tonight',
		title: 'Pick for tonight',
		description:
			'Picks something to watch at random from what’s released and still to watch, as the app’s Tonight page does, weighted towards titles suggested more often. Filter by film or series, length, genre or your streaming services.',
		inputSchema: {
			type: 'object',
			properties: {
				list: listRef,
				kind: kindProp,
				max_runtime: {
					type: 'integer',
					minimum: 1,
					description: 'Longest running time in minutes (per episode for a series).'
				},
				genre: { type: 'string', description: 'A genre, as TMDB names it, e.g. Thriller.' },
				on_my_services: {
					type: 'boolean',
					description: 'Only titles streaming on a service you have.'
				},
				favour_suggested: {
					type: 'boolean',
					description: 'Weight by how often each was suggested (default true).'
				},
				count: {
					type: 'integer',
					minimum: 1,
					maximum: 10,
					description: 'How many different picks (default 1).'
				}
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true },
		run: (args, context) => {
			const list = findList(args, context);
			const kind = toMediaType(oneOf(args, 'kind', KINDS));
			const maxRuntime = integer(args, 'max_runtime');
			const genre = text(args, 'genre', 60)?.toLowerCase();
			const mine = bool(args, 'on_my_services');
			const weighted = bool(args, 'favour_suggested') ?? true;
			const count = Math.min(10, Math.max(1, integer(args, 'count') ?? 1));
			const services = getPrefs(context.user.id).services;

			const pool = listItems(list.id, 'want', true).filter((item) => {
				if (item.comingSoon) return false;
				if (kind && item.mediaType !== kind) return false;
				if (maxRuntime && (!item.details?.runtime || item.details.runtime > maxRuntime)) {
					return false;
				}
				if (genre && !item.details?.genres.some((g) => g.toLowerCase() === genre)) return false;
				if (mine && !item.details?.providers?.stream.some((p) => services.includes(p.name))) {
					return false;
				}
				return true;
			});
			const left = [...pool];
			const picks: Item[] = [];
			while (picks.length < count && left.length) {
				const weight = (item: Item) => (weighted ? item.mentions : 1);
				let r = Math.random() * left.reduce((sum, item) => sum + weight(item), 0);
				let index = left.length - 1;
				for (let i = 0; i < left.length; i++) {
					r -= weight(left[i]);
					if (r <= 0) {
						index = i;
						break;
					}
				}
				picks.push(...left.splice(index, 1));
			}
			return {
				list: { id: list.id, name: list.name },
				choseFrom: pool.length,
				picks: picks.map((item) => ({
					...summary(item, context, services),
					overview: item.details?.overview ?? null
				}))
			};
		}
	},
	{
		name: 'search_tmdb',
		title: 'Search TMDB',
		description:
			'Searches TMDB for films and series, to find the right one before adding or matching a title. Says if a result is already on the list.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'The title to look for.' },
				kind: kindProp,
				year: { type: 'integer', description: 'Release year, to narrow it down.' },
				list: listRef
			},
			required: ['query'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
		run: async (args, context) => {
			requireTmdb();
			const query = requiredText(args, 'query', 200);
			const list = findList(args, context);
			let results;
			try {
				results = await search(
					query,
					toMediaType(oneOf(args, 'kind', KINDS)),
					integer(args, 'year')
				);
			} catch {
				throw new ToolError('TMDB didn’t answer. Try again in a moment.');
			}
			return {
				results: results.slice(0, 10).map(({ result }) => ({
					kind: toKind(result.mediaType),
					tmdb_id: result.tmdbId,
					title: result.title,
					year: result.year,
					overview: result.overview?.slice(0, 300) ?? null,
					onListAs: findOnListByTmdb(list.id, result.mediaType, result.tmdbId)?.id ?? null
				}))
			};
		}
	},
	{
		name: 'add_items',
		title: 'Add titles',
		description:
			'Adds films or series to a list. Give a TMDB id and kind (from search_tmdb) to match it exactly; otherwise the title is matched in the background, helped by a year and kind. A title already on the list counts as suggested again (one more mention) unless if_already_listed says otherwise.',
		inputSchema: {
			type: 'object',
			properties: {
				list: listRef,
				items: {
					type: 'array',
					minItems: 1,
					maxItems: 50,
					items: {
						type: 'object',
						properties: {
							title: { type: 'string' },
							kind: kindProp,
							year: { type: 'integer', description: 'Release year, to help matching.' },
							tmdb_id: {
								type: 'integer',
								description: 'The TMDB id, with kind, to match exactly.'
							},
							recommended_by: { type: 'string', description: 'Who suggested it.' },
							note: { type: 'string' },
							mentions: {
								type: 'integer',
								minimum: 1,
								maximum: 99,
								description: 'How many times it’s been suggested (default 1).'
							}
						},
						required: ['title'],
						additionalProperties: false
					}
				},
				if_already_listed: {
					type: 'string',
					enum: ['count_again', 'skip', 'add_anyway'],
					description: 'Default count_again: add one to its mentions.'
				}
			},
			required: ['items'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
		run: async (args, context) => {
			const list = findList(args, context);
			if (!Array.isArray(args.items) || !args.items.length) {
				throw new ToolError('“items” should be a list of titles to add.');
			}
			if (args.items.length > 50) throw new ToolError('Add at most 50 titles at a time.');
			const onDuplicate =
				oneOf(args, 'if_already_listed', ['count_again', 'skip', 'add_anyway'] as const) ??
				'count_again';

			// Check every title before adding any, so a mistake doesn't leave half a batch behind.
			const wanted = args.items.map((raw, i) => {
				if (!raw || typeof raw !== 'object') throw new ToolError(`Item ${i + 1} isn’t a title.`);
				const entry = raw as Args;
				const kind = toMediaType(oneOf(entry, 'kind', KINDS));
				const tmdbId = integer(entry, 'tmdb_id');
				if (tmdbId !== undefined && (!kind || tmdbId < 1)) {
					throw new ToolError(`Item ${i + 1}: a tmdb_id needs a kind (film or series) too.`);
				}
				const item: NewItem = {
					title: requiredText(entry, 'title', 200),
					kindHint: kind ?? null,
					yearHint: integer(entry, 'year') ?? null,
					recommendedBy: text(entry, 'recommended_by', 100) || null,
					note: text(entry, 'note', 1000) || null,
					mentions: integer(entry, 'mentions') ?? 1,
					tmdb: tmdbId !== undefined && kind ? { mediaType: kind, tmdbId } : null
				};
				return item;
			});
			if (wanted.some((item) => item.tmdb)) requireTmdb();

			const keys = existingKeys(list.id);
			const added: { id: number; title: string; url: string }[] = [];
			const countedAgain: { id: number; title: string }[] = [];
			const skipped: { title: string; alreadyListedAs: number }[] = [];
			for (const item of wanted) {
				const existing = item.tmdb
					? findOnListByTmdb(list.id, item.tmdb.mediaType, item.tmdb.tmdbId)
					: keys.get(titleKey(item.title));
				if (existing && onDuplicate !== 'add_anyway') {
					if (onDuplicate === 'count_again') {
						bumpMentions(existing.id);
						countedAgain.push({
							id: existing.id,
							title: getItem(existing.id)?.displayTitle ?? item.title
						});
					} else {
						skipped.push({ title: item.title, alreadyListedAs: existing.id });
					}
					continue;
				}
				const [id] = addItems(list.id, context.user.id, [item]);
				keys.set(titleKey(item.title), { id, title: item.title, status: 'want' });
				added.push({ id, title: item.title, url: `${context.origin}/item/${id}` });
				// A picked match skips the background matcher, so fetch its details now.
				if (item.tmdb) await ensureDetails(item.tmdb.mediaType, item.tmdb.tmdbId);
			}
			if (wanted.some((item) => !item.tmdb)) kickEnrichment();
			return { list: { id: list.id, name: list.name }, added, countedAgain, skipped };
		}
	},
	{
		name: 'update_item',
		title: 'Edit a title',
		description:
			'Changes a title’s name, who suggested it, its note, how many times it’s been suggested, its UK release date (to correct TMDB’s) or whether it’s a film or series. Leave out what shouldn’t change; give null to clear a field.',
		inputSchema: {
			type: 'object',
			properties: {
				item: itemRef,
				title: { type: 'string' },
				recommended_by: { type: ['string', 'null'] },
				note: { type: ['string', 'null'] },
				mentions: { type: 'integer', minimum: 1, maximum: 99 },
				release_date: {
					type: ['string', 'null'],
					format: 'date',
					description: 'Overrides TMDB’s UK release date; null goes back to TMDB’s.'
				},
				kind: { type: ['string', 'null'], enum: [...KINDS, null], description: 'Film or series.' }
			},
			required: ['item'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
		run: (args, context) => {
			const item = findItem(args, context);
			const title = text(args, 'title', 200);
			if (title === '') throw new ToolError('The title can’t be empty.');
			const recommendedBy = clearable(args, 'recommended_by', 100);
			const note = clearable(args, 'note', 1000);
			const release = 'release_date' in args ? (day(args, 'release_date') ?? null) : undefined;
			const kind = 'kind' in args ? (toMediaType(oneOf(args, 'kind', KINDS)) ?? null) : undefined;
			const mentions = integer(args, 'mentions');
			if (mentions !== undefined && (mentions < 1 || mentions > 99)) {
				throw new ToolError('“mentions” should be from 1 to 99.');
			}
			const edit: ItemEdit = {
				title: title ?? item.title,
				recommendedBy: recommendedBy === undefined ? item.recommendedBy : recommendedBy,
				note: note === undefined ? item.note : note,
				mentions: mentions ?? item.mentions,
				releaseOverride: release === undefined ? item.releaseOverride : release,
				kindHint: kind === undefined ? item.kindHint : kind
			};
			updateItem(item.id, edit);
			return details(getItem(item.id)!, context, getPrefs(context.user.id).services);
		}
	},
	{
		name: 'match_item',
		title: 'Change a title’s match',
		description:
			'Matches a title to a TMDB film or series (find it with search_tmdb), for when the automatic match is wrong, or marks it as having no match.',
		inputSchema: {
			type: 'object',
			properties: {
				item: itemRef,
				tmdb_id: { type: 'integer' },
				kind: kindProp,
				no_match: {
					type: 'boolean',
					description: 'True to unmatch it: it keeps its typed title, without TMDB details.'
				}
			},
			required: ['item'],
			additionalProperties: false
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true
		},
		run: async (args, context) => {
			const item = findItem(args, context);
			if (bool(args, 'no_match')) {
				setMatch(item.id, null);
			} else {
				requireTmdb();
				const mediaType = toMediaType(oneOf(args, 'kind', KINDS));
				const tmdbId = integer(args, 'tmdb_id');
				if (!mediaType || !tmdbId || tmdbId < 1) {
					throw new ToolError('Give a tmdb_id and kind (from search_tmdb), or no_match: true.');
				}
				try {
					await fetchDetails(mediaType, tmdbId);
				} catch {
					throw new ToolError('TMDB didn’t answer, or has no such title. Check the id and kind.');
				}
				setMatch(item.id, { mediaType, tmdbId });
			}
			return details(getItem(item.id)!, context, getPrefs(context.user.id).services);
		}
	},
	{
		name: 'mark_watched',
		title: 'Mark as watched',
		description:
			'Marks a title as watched and adds a diary entry for you, with the date (default today), a rating and a review. If it’s already watched, this adds another viewing to the diary.',
		inputSchema: {
			type: 'object',
			properties: {
				item: itemRef,
				watched_on: { type: 'string', format: 'date', description: 'Default today.' },
				stars: {
					type: 'number',
					minimum: 0.5,
					maximum: 5,
					multipleOf: 0.5,
					description: 'Rating in half stars.'
				},
				review: { type: 'string', description: 'A few words about it.' },
				diary: {
					type: 'boolean',
					description: 'False to mark it watched without a diary entry (default true).'
				}
			},
			required: ['item'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
		run: (args, context) => {
			const item = findItem(args, context);
			const log =
				bool(args, 'diary') === false
					? null
					: {
							watchedOn: day(args, 'watched_on') ?? todayIso(),
							rating: rating(args, 'stars'),
							review: text(args, 'review', 4000) || null
						};
			if (item.status === 'watched') {
				if (!log)
					throw new ToolError(
						'It’s already watched. Leave out diary: false to log another viewing.'
					);
				addDiary(item.id, context.user.id, log);
			} else {
				markWatched(item.id, context.user.id, log);
			}
			return details(getItem(item.id)!, context, getPrefs(context.user.id).services);
		}
	},
	{
		name: 'mark_unwatched',
		title: 'Back to watch',
		description: 'Puts a watched title back on the list to watch. Its diary entries are kept.',
		inputSchema: {
			type: 'object',
			properties: { item: itemRef },
			required: ['item'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
		run: (args, context) => {
			const item = findItem(args, context);
			markUnwatched(item.id);
			return details(getItem(item.id)!, context, getPrefs(context.user.id).services);
		}
	},
	{
		name: 'create_list',
		title: 'Make a list',
		description: 'Makes a new list, owned by you. Share it with people from the app’s Lists page.',
		inputSchema: {
			type: 'object',
			properties: { name: { type: 'string' } },
			required: ['name'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
		run: (args, context) => {
			const name = requiredText(args, 'name', 80);
			const id = createList(context.user.id, name);
			return { id, name, url: `${context.origin}/lists?list=${id}` };
		}
	},
	{
		name: 'rename_list',
		title: 'Rename a list',
		description: 'Renames a list. Only its owner can.',
		inputSchema: {
			type: 'object',
			properties: { list: listRef, name: { type: 'string' } },
			required: ['list', 'name'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
		run: (args, context) => {
			const list = findList(args, context);
			if (list.role !== 'owner') throw new ToolError('Only the list’s owner can rename it.');
			const name = requiredText(args, 'name', 80);
			renameList(list.id, name);
			return { id: list.id, name };
		}
	}
];
