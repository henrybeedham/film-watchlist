import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// The SQLite database lives in ./data; don't reload pages when it changes.
	server: { watch: { ignored: ['**/data/**'] } },
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// SvelteKit's own cross-site form check is off because it also refuses form posts that
			// carry no Origin header, which is how MCP apps call the OAuth token endpoint. The same
			// check, with that exception, is in hooks.server.ts.
			csrf: { trustedOrigins: ['*'] },
			// Content-Security-Policy. SvelteKit adds a nonce for its own inline scripts and for the
			// one in app.html (%sveltekit.nonce%). Inline styles are allowed because Svelte and
			// bits-ui set style attributes; scripts are what matter for XSS.
			csp: {
				mode: 'auto',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					'img-src': ['self', 'data:', 'https://image.tmdb.org'],
					'font-src': ['self', 'data:'],
					'connect-src': ['self'],
					'manifest-src': ['self'],
					'worker-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['self'],
					'form-action': ['self'],
					'frame-ancestors': ['none']
				}
			}
		})
	]
});
