<script lang="ts">
	import { logo } from '#lib/format.js';
	import type { Provider } from '#lib/types.js';

	let {
		providers,
		mine = [],
		max = 4,
		size = 'sm',
		fallback = null
	}: {
		providers: Provider[];
		mine?: string[];
		max?: number;
		size?: 'sm' | 'md';
		/** Where a logo goes when there's no direct link for that service (TMDB's watch page). */
		fallback?: string | null;
	} = $props();

	// Services the person has come first.
	const sorted = $derived(
		[...providers].sort((a, b) => Number(mine.includes(b.name)) - Number(mine.includes(a.name)))
	);
	const shown = $derived(sorted.slice(0, max));
	const dim = $derived(size === 'sm' ? 'size-6' : 'size-9');
</script>

{#if providers.length}
	<span class="inline-flex items-center gap-1">
		{#each shown as p (p.id)}
			{@const src = logo(p.logo)}
			{@const href = p.url ?? fallback}
			<svelte:element
				this={href ? 'a' : 'span'}
				{href}
				target={href ? '_blank' : undefined}
				rel={href ? 'noopener noreferrer' : undefined}
				title={(href && p.url ? `Watch on ${p.name}` : p.name) +
					(mine.includes(p.name) ? ' (you have this)' : '')}
				class="relative {dim} shrink-0 overflow-hidden rounded-[22%] transition-[opacity,filter] duration-150 motion-reduce:transition-none {mine.length &&
				!mine.includes(p.name)
					? 'opacity-40 grayscale'
					: ''} {href ? 'hover:opacity-100 hover:grayscale-0 focus-visible:opacity-100' : ''}"
			>
				{#if src}
					<img {src} alt={p.name} class="size-full object-cover" loading="lazy" />
				{:else}
					<span class="grid size-full place-items-center bg-muted text-[0.5rem]">
						{p.name.slice(0, 2)}
					</span>
				{/if}
			</svelte:element>
		{/each}
		{#if sorted.length > max}
			<span class="figures text-xs text-muted-foreground">+{sorted.length - max}</span>
		{/if}
	</span>
{/if}
