<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getAuthContext } from '$lib/stores/auth.svelte';

	const auth = getAuthContext();

	let isLoggingOut = $state(false);
	let logoutError = $state<string | null>(null);

	async function handleLogout() {
		if (isLoggingOut || auth.isLoading) return;

		isLoggingOut = true;
		logoutError = null;

		try {
			await auth.logout();
			await goto(resolve('/login'), { invalidateAll: true });
		} catch (err: unknown) {
			// Even though local state was cleared, notify user if backend session revocation failed
			logoutError = err instanceof Error ? err.message : 'Gagal mencabut sesi di server.';
			// Still redirect to login since local state is cleared
			await goto(resolve('/login'), { invalidateAll: true });
		} finally {
			isLoggingOut = false;
		}
	}
</script>

<header class="border-b border-gray-200 bg-white shadow-xs">
	<div class="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6 lg:px-8">
		<div class="flex items-center gap-6">
			<a href={resolve('/')} class="text-xl font-bold tracking-tight text-gray-900">
				Kapsel <span class="text-xs font-semibold text-blue-600">AI</span>
			</a>
			{#if auth.isAuthenticated}
				<a
					href={resolve('/')}
					class="text-sm font-medium text-gray-600 transition-colors hover:text-gray-900"
				>
					Dashboard
				</a>
			{/if}
		</div>

		<nav class="flex items-center gap-4">
			{#if auth.isLoading && !auth.isInitialized}
				<div class="text-sm text-gray-400">Memeriksa sesi...</div>
			{:else if auth.isAuthenticated && auth.user}
				<div class="flex items-center gap-3">
					<div class="hidden text-right sm:block">
						<div class="text-sm font-medium text-gray-900">{auth.user.email}</div>
						<div class="text-xs text-gray-500 capitalize">Role: {auth.user.role}</div>
					</div>
					<button
						type="button"
						onclick={handleLogout}
						disabled={isLoggingOut || auth.isLoading}
						class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 shadow-xs hover:bg-gray-50 focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
					>
						{#if isLoggingOut}
							Keluar...
						{:else}
							Logout
						{/if}
					</button>
				</div>
			{:else}
				<div class="flex items-center gap-2">
					<a
						href={resolve('/login')}
						class="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 hover:text-gray-900"
					>
						Masuk
					</a>
					<a
						href={resolve('/register')}
						class="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white shadow-xs hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:outline-none"
					>
						Daftar
					</a>
				</div>
			{/if}
		</nav>
	</div>

	{#if logoutError}
		<div
			class="border-t border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs text-amber-800"
			role="alert"
		>
			Peringatan: {logoutError} (Sesi lokal telah dibersihkan).
		</div>
	{/if}
</header>
