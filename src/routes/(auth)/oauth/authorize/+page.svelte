<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let busy = $state(false);
	const problem = $derived(form?.problem ?? data.problem);

	// Back to the app once it's decided (the action explains why this isn't a redirect).
	$effect(() => {
		if (form?.location) location.href = form.location;
	});
</script>

<svelte:head>
	<title>Connect an app · Watchlist</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="grid gap-5">
	{#if form?.location}
		<h1 class="display text-3xl">Returning to the app</h1>
		<p class="text-muted-foreground">
			If nothing happens, <a href={form.location} class="underline">continue to the app</a>.
		</p>
	{:else if problem}
		<h1 class="display text-3xl">Can’t connect</h1>
		<p role="alert" class="text-sm text-destructive">{problem}</p>
	{:else}
		<div>
			<h1 class="display text-3xl wrap-anywhere">Connect {data.app}?</h1>
			<p class="mt-3 text-muted-foreground">
				{data.app} wants to use Watchlist as you, {data.account?.name}. It will be able to see your
				lists and diary, add titles, edit them, tick them off and make lists. It can’t delete
				anything, or invite anyone.
			</p>
			<p class="mt-3 text-sm text-muted-foreground">
				It will return to <strong class="text-foreground">{data.returnsTo}</strong>. You can
				disconnect it at any time in Settings.
			</p>
		</div>
		<form
			method="POST"
			class="flex justify-end gap-3"
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					await update({ reset: false });
					busy = false;
				};
			}}
		>
			{#each Object.entries(data.params ?? {}) as [name, value] (name)}
				<input type="hidden" {name} {value} />
			{/each}
			<Button type="submit" name="decision" value="deny" variant="outline" disabled={busy}>
				Cancel
			</Button>
			<Button type="submit" name="decision" value="allow" disabled={busy}>Allow</Button>
		</form>
	{/if}
</div>
