<script lang="ts">
	import { page } from '$app/state';

	const status = $derived(page.status);
	const message = $derived(
		page.error?.message ||
			(status === 503
				? 'Layanan autentikasi sedang tidak tersedia. Silakan coba lagi.'
				: 'Terjadi kesalahan saat memproses permintaan.')
	);

	function handleRetry() {
		window.location.reload();
	}
</script>

<svelte:head>
	<title>Error {status} — Kapsel AI Engineering</title>
</svelte:head>

<div class="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12 sm:px-6 lg:px-8">
	<div
		class="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm"
	>
		<div
			class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-lg font-bold text-red-600"
		>
			{status}
		</div>
		<h1 class="mt-4 text-xl font-bold tracking-tight text-gray-900">
			{#if status === 503}
				Layanan Tidak Tersedia
			{:else if status === 500}
				Kesalahan Konfigurasi Server
			{:else}
				Terjadi Kesalahan
			{/if}
		</h1>
		<p class="mt-2 text-sm text-gray-600" role="alert">
			{message}
		</p>
		<div class="mt-6">
			<button
				type="button"
				onclick={handleRetry}
				class="inline-flex justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-none"
			>
				Coba Lagi
			</button>
		</div>
	</div>
</div>
