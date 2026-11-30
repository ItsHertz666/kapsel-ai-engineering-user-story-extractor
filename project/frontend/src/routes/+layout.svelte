<script lang="ts">
	import './layout.css';
	import favicon from '$lib/assets/favicon.svg';
	import { onMount, untrack } from 'svelte';
	import { csrfManager } from '$lib/api/client';
	import { createAuthStore, setAuthContext } from '$lib/stores/auth.svelte';
	import Navbar from '$lib/components/Navbar.svelte';

	let { data, children } = $props();

	// Establish per-root component tree isolated AuthStore seeded with SSR-validated session
	const auth = setAuthContext(
		createAuthStore({
			initialUser: untrack(() => data.user),
			initialized: true
		})
	);

	// Keep reactive store aligned when server layout data is invalidated after login/logout
	$effect(() => {
		auth.syncFromServer(data.user);
	});

	// Retrieve a fresh in-memory CSRF token after browser load/reload when authenticated
	onMount(() => {
		if (auth.isAuthenticated) {
			csrfManager.refreshToken().catch(() => {
				// Subsequent mutations will call ensureToken() and fail closed if still unavailable
			});
		}
	});

	function handleRetry() {
		auth.initialize(true);
	}
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

<div class="flex min-h-screen flex-col bg-gray-50 text-gray-900">
	<Navbar />

	{#if auth.error && !auth.isInitialized}
		<div
			class="border-b border-red-200 bg-red-50 px-4 py-2.5 text-center text-sm text-red-700"
			role="alert"
		>
			<div class="mx-auto flex max-w-7xl items-center justify-center gap-3">
				<span>Gagal menghubungkan ke server sesi: {auth.error}</span>
				<button
					type="button"
					onclick={handleRetry}
					disabled={auth.isLoading}
					class="rounded-md bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-800 hover:bg-red-200 focus:ring-2 focus:ring-red-500 focus:outline-none disabled:opacity-50"
				>
					{auth.isLoading ? 'Mencoba...' : 'Coba Lagi'}
				</button>
			</div>
		</div>
	{/if}

	<main class="flex-1">
		{@render children()}
	</main>
</div>
