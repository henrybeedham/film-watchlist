<script lang="ts">
	import { voteCount } from '#lib/format.js';
	import type { Title } from '#lib/types.js';

	let { title }: { title: Title } = $props();

	interface Score {
		source: string;
		value: string;
		unit: string;
		note: string;
		href: string;
	}

	const votes = (n: number | null) => (n ? `${voteCount(n)} vote${n === 1 ? '' : 's'}` : '');

	const scores = $derived.by(() => {
		const r = title.ratings;
		const list: Score[] = [];
		if (r?.imdb) {
			list.push({
				source: 'IMDb',
				value: r.imdb.score.toFixed(1),
				unit: '/10',
				note: votes(r.imdb.votes),
				href: r.imdbId
					? `https://www.imdb.com/title/${r.imdbId}/`
					: `https://www.imdb.com/find/?q=${encodeURIComponent(title.title)}`
			});
		}
		if (r?.tomatoes) {
			const { score, certified } = r.tomatoes;
			list.push({
				source: 'Rotten Tomatoes',
				value: String(score),
				unit: '%',
				note: certified ? 'Certified Fresh' : score >= 60 ? 'Fresh' : 'Rotten',
				// There's no Rotten Tomatoes id to link with, so this goes to its search.
				href: `https://www.rottentomatoes.com/search?search=${encodeURIComponent(title.title)}`
			});
		}
		if (r?.tmdb) {
			list.push({
				source: 'TMDB',
				value: r.tmdb.score.toFixed(1),
				unit: '/10',
				note: votes(r.tmdb.votes),
				href: `https://www.themoviedb.org/${title.mediaType}/${title.tmdbId}`
			});
		}
		return list;
	});
</script>

{#if scores.length}
	<ul class="flex flex-wrap gap-x-8 gap-y-4" aria-label="Ratings">
		{#each scores as s (s.source)}
			<li>
				<a href={s.href} target="_blank" rel="noopener noreferrer" class="group block">
					<span class="block text-sm text-muted-foreground">{s.source}</span>
					<span class="figures block text-2xl leading-tight font-medium">
						<span class="underline-offset-4 group-hover:underline group-hover:decoration-1">
							{s.value}
						</span><span class="text-sm font-normal text-muted-foreground">{s.unit}</span>
					</span>
					{#if s.note}<span class="figures block text-xs text-muted-foreground">{s.note}</span>{/if}
				</a>
			</li>
		{/each}
	</ul>
{/if}
