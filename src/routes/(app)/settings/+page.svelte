<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Copy from '@lucide/svelte/icons/copy';
	import { logo, shortDate } from '#lib/format.js';
	import { MODES, THEMES } from '#lib/themes.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let appearanceForm: HTMLFormElement | undefined = $state();
	let selectedServices = $derived(new Set(data.services));

	// Previews follow the light/dark mode currently showing.
	let dark = $state(false);
	$effect(() => {
		void data.mode;
		const root = document.documentElement;
		dark = root.classList.contains('dark');
		const obs = new MutationObserver(() => (dark = root.classList.contains('dark')));
		obs.observe(root, { attributes: true, attributeFilter: ['class'] });
		return () => obs.disconnect();
	});

	const siteName = $derived(THEMES.find((t) => t.id === data.siteTheme)?.name ?? '');
	const themeOptions = $derived([
		{
			value: 'site',
			id: data.siteTheme,
			name: 'Site default',
			blurb: `Currently ${siteName}. Follows the site if its default changes.`,
			checked: data.themeChoice === null
		},
		...THEMES.map((t) => ({
			value: t.id,
			id: t.id,
			name: t.name,
			blurb: t.blurb,
			checked: data.themeChoice === t.id
		}))
	]);

	/** The token just made: shown once, then gone for good. */
	let freshToken = $state<string | null>(null);
	const claudeCode = $derived(
		freshToken
			? `claude mcp add --transport http --scope user watchlist ${data.mcp.endpoint} --header "Authorization: Bearer ${freshToken}"`
			: `claude mcp add --transport http --scope user watchlist ${data.mcp.endpoint}`
	);

	async function copy(value: string, what: string) {
		try {
			await navigator.clipboard.writeText(value);
			toast.success(`${what} copied.`);
		} catch {
			toast.error(`Couldn’t copy the ${what.toLowerCase()}. Select it and copy it by hand.`);
		}
	}

	const quiet =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			await update({ reset: false });
</script>

<svelte:head><title>Settings · Watchlist</title></svelte:head>

<h1 class="display mb-8 text-4xl sm:text-5xl">Settings</h1>

<form method="POST" action="?/appearance" bind:this={appearanceForm} use:enhance={quiet}>
	<section class="mb-12">
		<h2 class="label mb-1">Theme</h2>
		<p class="mb-4 text-sm text-muted-foreground">Only changes how it looks for you.</p>
		<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
			{#each themeOptions as t (t.value)}
				<label class="group cursor-pointer">
					<input
						type="radio"
						name="theme"
						value={t.value}
						checked={t.checked}
						class="peer sr-only"
						onchange={() => appearanceForm?.requestSubmit()}
					/>
					<!-- A live specimen, drawn with the theme's own tokens. -->
					<div
						data-theme={t.id}
						class="{dark
							? 'dark'
							: ''} rounded-[var(--radius)] border bg-background p-4 text-foreground ring-offset-2 ring-offset-[var(--background)] transition-shadow duration-150 group-hover:border-foreground/40 peer-checked:ring-2 peer-checked:ring-[var(--ring)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--ring)]"
						style="font-family: var(--font-body-face)"
					>
						<div class="flex items-start gap-3">
							<div class="aspect-[2/3] w-10 shrink-0 rounded-sm bg-highlight/80"></div>
							<div class="min-w-0">
								<p class="display text-xl">The Usual Suspects</p>
								<p class="mt-0.5 text-xs text-muted-foreground">1995 · Film · 1 h 46 min</p>
							</div>
							<span class="ml-auto font-mono text-xs text-primary">×2</span>
						</div>
						<div class="mt-3 flex items-center gap-2">
							<span
								class="rounded-[var(--radius)] bg-primary px-2 py-1 text-[0.65rem] text-primary-foreground"
							>
								Watched it
							</span>
							<span class="h-px flex-1 bg-border"></span>
						</div>
					</div>
					<p class="mt-2 font-medium">{t.name}</p>
					<p class="text-sm text-muted-foreground">{t.blurb}</p>
				</label>
			{/each}
		</div>
	</section>

	<section class="mb-12">
		<h2 class="label mb-3">Light or dark</h2>
		<div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Light or dark">
			{#each MODES as m (m.id)}
				<label
					class="flex h-9 cursor-pointer items-center rounded-md border px-3 text-sm has-checked:border-primary has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-2 has-focus-visible:ring-[var(--ring)]"
				>
					<input
						type="radio"
						name="mode"
						value={m.id}
						checked={data.mode === m.id}
						class="sr-only"
						onchange={() => appearanceForm?.requestSubmit()}
					/>
					{m.name}
				</label>
			{/each}
		</div>
	</section>
</form>

{#if data.tmdbEnabled}
	<section class="mb-12">
		<h2 class="label mb-1">Your streaming services</h2>
		<p class="mb-4 max-w-xl text-sm text-muted-foreground">
			Tick the ones you pay for. They’re shown first and highlighted, and you can filter the list
			and tonight’s pick to them.
		</p>
		<form
			method="POST"
			action="?/services"
			use:enhance={() =>
				async ({ result, update }) => {
					if (result.type === 'success') toast.success('Services saved.');
					await update({ reset: false });
				}}
		>
			<ul class="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-1">
				{#each data.catalogue as p (p.id)}
					{@const src = logo(p.logo)}
					<li>
						<label
							class="flex cursor-pointer items-center gap-2.5 rounded-md px-1 py-1.5 text-sm hover:bg-accent"
						>
							<input
								type="checkbox"
								name="service"
								value={p.name}
								checked={selectedServices.has(p.name)}
								class="accent-[var(--primary)]"
							/>
							<span class="size-7 shrink-0 overflow-hidden rounded-[22%] bg-muted">
								{#if src}<img {src} alt="" class="size-full object-cover" loading="lazy" />{/if}
							</span>
							<span class="truncate">{p.name}</span>
						</label>
					</li>
				{/each}
			</ul>
			<Button type="submit" class="mt-4">Save services</Button>
		</form>
	</section>
{/if}

<section class="mb-12 grid max-w-3xl gap-10 sm:grid-cols-2">
	<form
		method="POST"
		action="?/name"
		class="grid content-start gap-3"
		use:enhance={() =>
			async ({ result, update }) => {
				if (result.type === 'success') toast.success('Name saved.');
				await update({ reset: false });
			}}
	>
		<h2 class="label">Your name</h2>
		<div class="grid gap-2">
			<Label for="name" class="sr-only">Name</Label>
			<Input id="name" name="name" value={data.user?.name ?? ''} autocomplete="name" />
			<p class="text-xs text-muted-foreground">
				Shown to people you share lists with. Signed in as {data.user?.email}.
			</p>
		</div>
		{#if form?.nameMessage}<p class="text-sm text-destructive">{form.nameMessage}</p>{/if}
		<Button type="submit" variant="outline" class="justify-self-start">Save name</Button>
	</form>

	<form
		method="POST"
		action="?/password"
		class="grid content-start gap-3"
		use:enhance={() =>
			async ({ result, update }) => {
				if (result.type === 'success')
					toast.success('Password changed. Other devices have been signed out.');
				await update();
			}}
	>
		<h2 class="label">Change password</h2>
		<div class="grid gap-2">
			<Label for="current">Current password</Label>
			<Input id="current" name="current" type="password" autocomplete="current-password" required />
		</div>
		<div class="grid gap-2">
			<Label for="new">New password</Label>
			<Input
				id="new"
				name="new"
				type="password"
				autocomplete="new-password"
				minlength={8}
				required
			/>
		</div>
		{#if form?.passwordMessage}<p class="text-sm text-destructive">{form.passwordMessage}</p>{/if}
		<Button type="submit" variant="outline" class="justify-self-start">Change password</Button>
	</form>
</section>

<section class="mb-12 max-w-xl">
	<h2 class="label mb-1">Letterboxd</h2>
	<p class="mb-3 text-sm text-muted-foreground">
		Bring over your watchlist, the films you’ve seen, and your diary with its ratings and reviews.
	</p>
	<Button href="/import" variant="outline">Import from Letterboxd</Button>
</section>

<section class="mb-12 max-w-2xl">
	<h2 class="label mb-1">Connect an AI assistant</h2>
	<p class="mb-4 text-sm text-muted-foreground">
		Claude, ChatGPT and other apps that speak MCP can look through your lists, add titles, edit
		them, tick them off and pick something for tonight, as you. They can’t delete anything or invite
		anyone.
	</p>

	<div class="flex gap-2">
		<Label for="mcp-endpoint" class="sr-only">Server address</Label>
		<Input id="mcp-endpoint" value={data.mcp.endpoint} readonly class="min-w-0 flex-1 font-mono" />
		<Button variant="outline" onclick={() => copy(data.mcp.endpoint, 'Address')}>
			<Copy class="size-4" /> Copy
		</Button>
	</div>
	<p class="mt-3 text-sm text-muted-foreground">
		In Claude or ChatGPT, add a custom connector with this address and sign in when it asks. In
		Claude Code, run the command below, then <code class="font-mono">/mcp</code> to sign in.
	</p>
	<div class="relative mt-3">
		<pre
			class="overflow-x-auto rounded-md border bg-muted/50 py-3 pr-12 pl-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">{claudeCode}</pre>
		<Button
			variant="ghost"
			size="icon"
			class="absolute top-1.5 right-1.5"
			aria-label="Copy the command"
			onclick={() => copy(claudeCode, 'Command')}
		>
			<Copy class="size-4" />
		</Button>
	</div>

	<h3 class="mt-8 mb-1 font-medium">Apps that take a token</h3>
	<p class="mb-3 text-sm text-muted-foreground">
		For apps that can’t sign in, make a token and send it as
		<code class="font-mono">Authorization: Bearer …</code>. It acts as you until you disconnect it.
	</p>
	<form
		method="POST"
		action="?/createToken"
		class="flex gap-2"
		use:enhance={() =>
			async ({ result, update }) => {
				const token = result.type === 'success' ? result.data?.token : undefined;
				if (typeof token === 'string') freshToken = token;
				await update();
			}}
	>
		<Label for="token-name" class="sr-only">Which app</Label>
		<Input
			id="token-name"
			name="name"
			placeholder="Which app, e.g. Cursor"
			maxlength={100}
			class="min-w-0 flex-1"
		/>
		<Button type="submit" variant="outline">Make a token</Button>
	</form>
	{#if form?.tokenMessage}<p class="mt-2 text-sm text-destructive">{form.tokenMessage}</p>{/if}
	{#if freshToken}
		<div class="mt-3 grid gap-2 rounded-md border border-primary/50 bg-primary/5 p-3">
			<p class="label">Your new token</p>
			<code class="font-mono text-sm break-all">{freshToken}</code>
			<div class="flex flex-wrap items-center gap-3">
				<Button size="sm" variant="outline" onclick={() => copy(freshToken!, 'Token')}>
					<Copy class="size-4" /> Copy token
				</Button>
				<p class="text-xs text-muted-foreground">
					It won’t be shown again. The Claude Code command above now includes it.
				</p>
			</div>
		</div>
	{/if}

	<h3 class="mt-8 mb-2 font-medium">Connected apps</h3>
	{#if data.mcp.tokens.length}
		<ul class="divide-y border-y">
			{#each data.mcp.tokens as token (token.id)}
				<li class="flex items-center gap-3 py-2.5">
					<div class="min-w-0 flex-1">
						<p class="truncate text-sm">{token.name}</p>
						<p class="text-xs text-muted-foreground">
							Made {shortDate(token.createdAt)} · {token.lastUsedAt
								? `last used ${shortDate(token.lastUsedAt)}`
								: 'not used yet'}
						</p>
					</div>
					<form
						method="POST"
						action="?/revokeToken"
						use:enhance={({ cancel }) => {
							if (!confirm(`Disconnect “${token.name}”? It loses access straight away.`)) cancel();
							return async ({ result, update }) => {
								if (result.type === 'success') toast.success('Disconnected.');
								await update();
							};
						}}
					>
						<input type="hidden" name="id" value={token.id} />
						<Button type="submit" size="sm" variant="ghost" class="text-destructive">
							Disconnect
						</Button>
					</form>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-muted-foreground">None yet.</p>
	{/if}

	<details class="mt-6 text-sm">
		<summary class="cursor-pointer text-muted-foreground hover:text-foreground">
			What connected apps can do
		</summary>
		<dl class="mt-3 grid gap-3">
			{#each data.mcp.tools as tool (tool.name)}
				<div>
					<dt class="font-medium">
						{tool.title}
						{#if tool.writes}<span class="ml-1 text-xs font-normal text-muted-foreground">
								· changes things
							</span>{/if}
					</dt>
					<dd class="text-muted-foreground">{tool.description}</dd>
				</div>
			{/each}
		</dl>
	</details>
</section>

<section class="mb-12 max-w-xl">
	<h2 class="label mb-1">Invite someone to Watchlist</h2>
	<p class="mb-3 text-sm text-muted-foreground">
		They get their own account and list, without joining any of yours. The link works once and lasts
		seven days.
	</p>
	<form
		method="POST"
		action="?/invite"
		use:enhance={() =>
			async ({ result }) => {
				const token = result.type === 'success' ? result.data?.invite : undefined;
				if (typeof token !== 'string') return void toast.error('Couldn’t make an invite link.');
				const link = `${location.origin}/invite/${token}`;
				try {
					await navigator.clipboard.writeText(link);
					toast.success('Invite link copied. Send it to them.');
				} catch {
					toast(`Send them this link: ${link}`, { duration: 30_000 });
				}
			}}
	>
		<Button type="submit" variant="outline">Invite someone</Button>
	</form>
</section>

<section class="max-w-xl border-t pt-6">
	<h2 class="label mb-2">On your phone</h2>
	<p class="text-sm leading-relaxed text-muted-foreground">
		In Safari, tap Share, then Add to Home Screen. Watchlist opens like an app, and the box at the
		top of To watch is the quickest way to add something the moment it’s recommended.
	</p>
</section>
