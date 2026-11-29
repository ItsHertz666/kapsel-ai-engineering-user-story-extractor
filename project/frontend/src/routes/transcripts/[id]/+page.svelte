<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { transcriptsApi, ApiError } from '$lib/api/client';
	import type { TranscriptDetailResponse, UserStory } from '$lib/types/transcript';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import UserStoryCard from '$lib/components/UserStoryCard.svelte';

	let { data } = $props();

	let transcript = $state<TranscriptDetailResponse | null>(null);
	let isLoading = $state(true);
	let notFound = $state(false);
	let loadError = $state<string | null>(null);

	let isProcessing = $state(false);
	let processError = $state<string | null>(null);
	let processSuccess = $state<string | null>(null);
	let showRawText = $state(false);

	function formatDate(iso: string | null): string {
		if (!iso) return '—';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return '—';
		return d.toLocaleString('id-ID', {
			dateStyle: 'medium',
			timeStyle: 'short'
		});
	}

	async function loadDetail() {
		isLoading = true;
		loadError = null;
		notFound = false;

		try {
			transcript = await transcriptsApi.getById(data.transcriptId);
		} catch (err: unknown) {
			if (err instanceof ApiError) {
				if (err.status === 401) {
					await goto(resolve('/login'), { invalidateAll: true });
					return;
				}
				if (err.status === 404) {
					notFound = true;
					transcript = null;
					return;
				}
			}
			loadError =
				err instanceof Error ? err.message : 'Gagal memuat detail transkrip. Silakan coba lagi.';
		} finally {
			isLoading = false;
		}
	}

	onMount(() => {
		loadDetail();
	});

	async function handleTriggerProcessing() {
		if (!transcript || isProcessing || transcript.status === 'processing') return;

		isProcessing = true;
		processError = null;
		processSuccess = null;

		try {
			const res = await transcriptsApi.process(transcript.id);
			await loadDetail();
			processSuccess = `Ekstraksi AI selesai (Run #${res.run_number}): ${res.user_stories_count} User Story berhasil diekstrak.`;
		} catch (err: unknown) {
			if (err instanceof ApiError) {
				if (err.status === 401) {
					await goto(resolve('/login'), { invalidateAll: true });
					return;
				}
				if (err.status === 409) {
					processError = 'Transkrip ini sedang diproses. Mohon tunggu hingga selesai.';
					await loadDetail();
					return;
				}
				if (err.status === 404) {
					notFound = true;
					transcript = null;
					return;
				}
			}
			// Do not leak raw provider/model errors to the UI
			processError =
				'Proses ekstraksi AI gagal diselesaikan. Anda dapat mencoba memproses ulang transkrip ini.';
			await loadDetail();
		} finally {
			isProcessing = false;
		}
	}

	function handleStoryUpdated(updated: UserStory) {
		if (!transcript) return;
		transcript = {
			...transcript,
			userStories: transcript.userStories.map((s) => (s.id === updated.id ? updated : s))
		};
	}
</script>

<svelte:head>
	<title>
		{transcript?.originalFilename || `Transkrip #${data.transcriptId}`} — Kapsel AI Engineering
	</title>
</svelte:head>

<div class="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
	<div>
		<a
			href={resolve('/')}
			class="inline-flex items-center gap-1 text-sm font-medium text-gray-600 hover:text-gray-900"
		>
			← Kembali ke Dashboard
		</a>
	</div>

	{#if isLoading}
		<div class="space-y-4 rounded-2xl border border-gray-200 bg-white p-8 shadow-xs">
			<div class="h-6 w-64 animate-pulse rounded bg-gray-200"></div>
			<div class="h-4 w-48 animate-pulse rounded bg-gray-100"></div>
			<div class="h-24 w-full animate-pulse rounded-xl bg-gray-100"></div>
		</div>
	{:else if notFound}
		<div class="rounded-2xl border border-gray-200 bg-white p-12 text-center shadow-xs">
			<h1 class="text-xl font-bold text-gray-900">Transkrip Tidak Ditemukan</h1>
			<p class="mt-2 text-sm text-gray-500">
				Transkrip yang Anda cari tidak tersedia atau Anda tidak memiliki akses ke sumber daya ini.
			</p>
			<div class="mt-6">
				<a
					href={resolve('/')}
					class="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
				>
					Kembali ke Dashboard
				</a>
			</div>
		</div>
	{:else if loadError}
		<div
			class="flex flex-col items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 sm:flex-row sm:items-center"
			role="alert"
		>
			<span>{loadError}</span>
			<button
				type="button"
				onclick={loadDetail}
				class="rounded-lg bg-red-100 px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-200"
			>
				Coba Lagi
			</button>
		</div>
	{:else if transcript}
		<!-- Header & Metadata Card -->
		<section class="rounded-2xl border border-gray-200 bg-white p-6 shadow-xs">
			<div
				class="flex flex-col gap-4 border-b border-gray-100 pb-5 sm:flex-row sm:items-start sm:justify-between"
			>
				<div>
					<div class="flex flex-wrap items-center gap-3">
						<h1 class="text-2xl font-bold tracking-tight text-gray-900">
							{transcript.originalFilename || `Transkrip #${transcript.id}`}
						</h1>
						<StatusBadge status={isProcessing ? 'processing' : transcript.status} />
					</div>
					<div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
						<span>ID #{transcript.id}</span>
						<span>Dibuat: {formatDate(transcript.createdAt)}</span>
						<span>Diperbarui: {formatDate(transcript.updatedAt)}</span>
						<span>{transcript.userStories.length} User Stories</span>
					</div>
				</div>

				<div class="flex shrink-0 items-center gap-2">
					<button
						type="button"
						onclick={handleTriggerProcessing}
						disabled={isProcessing || transcript.status === 'processing'}
						class="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:bg-blue-400"
					>
						{#if isProcessing || transcript.status === 'processing'}
							<svg
								class="h-4 w-4 animate-spin text-white"
								xmlns="http://www.w3.org/2000/svg"
								fill="none"
								viewBox="0 0 24 24"
							>
								<circle
									class="opacity-25"
									cx="12"
									cy="12"
									r="10"
									stroke="currentColor"
									stroke-width="4"
								></circle>
								<path
									class="opacity-75"
									fill="currentColor"
									d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
								></path>
							</svg>
							Memproses AI...
						{:else if transcript.status === 'failed'}
							Coba Proses Ulang
						{:else if transcript.status === 'completed'}
							Proses Ulang dengan AI
						{:else}
							Proses dengan AI
						{/if}
					</button>
				</div>
			</div>

			{#if processError}
				<div
					class="mt-4 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700"
					role="alert"
				>
					{processError}
				</div>
			{:else if transcript.status === 'failed' && !isProcessing}
				<div
					class="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-800"
					role="status"
				>
					Ekstraksi terakhir gagal diselesaikan. Anda dapat menekan tombol "Coba Proses Ulang" di
					atas.
				</div>
			{/if}

			{#if processSuccess}
				<div
					class="mt-4 rounded-lg border border-green-200 bg-green-50 p-3.5 text-sm text-green-700"
					role="status"
				>
					{processSuccess}
				</div>
			{/if}

			<!-- Collapsible Owner Transcript Text -->
			<div class="mt-4">
				<button
					type="button"
					onclick={() => (showRawText = !showRawText)}
					class="text-xs font-medium text-blue-600 hover:text-blue-800 hover:underline"
				>
					{showRawText ? 'Sembunyikan Teks Transkrip' : 'Tampilkan Teks Transkrip'}
				</button>

				{#if showRawText}
					<div
						class="mt-3 max-h-72 overflow-y-auto rounded-xl border border-gray-200 bg-gray-50 p-4 text-xs leading-relaxed whitespace-pre-wrap text-gray-700"
					>
						{transcript.rawText}
					</div>
				{/if}
			</div>
		</section>

		<!-- Extracted User Stories Section -->
		<section class="space-y-4">
			<h2 class="text-lg font-semibold text-gray-900">
				Hasil Ekstraksi User Stories ({transcript.userStories.length})
			</h2>

			{#if transcript.userStories.length === 0}
				<div class="rounded-2xl border border-dashed border-gray-300 bg-white p-10 text-center">
					<p class="text-sm font-medium text-gray-700">Belum ada User Story yang diekstrak</p>
					<p class="mt-1 text-xs text-gray-500">
						Klik tombol <strong>Proses dengan AI</strong> di atas untuk mengekstrak User Stories dan Acceptance
						Criteria dari transkrip ini.
					</p>
				</div>
			{:else}
				<div class="space-y-4">
					{#each transcript.userStories as story, idx (story.id)}
						<UserStoryCard {story} index={idx} onUpdated={handleStoryUpdated} />
					{/each}
				</div>
			{/if}
		</section>
	{/if}
</div>
