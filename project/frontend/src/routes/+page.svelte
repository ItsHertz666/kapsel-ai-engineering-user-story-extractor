<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getAuthContext } from '$lib/stores/auth.svelte';
	import { transcriptsApi, ApiError } from '$lib/api/client';
	import type { TranscriptListItem, PaginationMeta } from '$lib/types/transcript';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import TranscriptSubmitForm from '$lib/components/TranscriptSubmitForm.svelte';

	const auth = getAuthContext();
	const PAGE_LIMIT = 20;

	let items = $state<TranscriptListItem[]>([]);
	let pagination = $state<PaginationMeta>({
		page: 1,
		limit: PAGE_LIMIT,
		total: 0,
		totalPages: 0
	});
	let isLoadingList = $state(true);
	let listError = $state<string | null>(null);
	let showCreateForm = $state(false);
	let requestSeq = 0;

	function formatDate(iso: string | null): string {
		if (!iso) return '—';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return '—';
		return d.toLocaleString('id-ID', {
			dateStyle: 'medium',
			timeStyle: 'short'
		});
	}

	async function loadTranscripts(page = 1) {
		const seq = ++requestSeq;
		isLoadingList = true;
		listError = null;

		try {
			const res = await transcriptsApi.list(page, PAGE_LIMIT);
			if (seq !== requestSeq) return;
			items = res.items;
			pagination = res.pagination;
		} catch (err: unknown) {
			if (seq !== requestSeq) return;
			if (err instanceof ApiError && err.status === 401) {
				await goto(resolve('/login'), { invalidateAll: true });
				return;
			}
			listError =
				err instanceof Error ? err.message : 'Gagal memuat daftar transkrip. Silakan coba lagi.';
		} finally {
			if (seq === requestSeq) {
				isLoadingList = false;
			}
		}
	}

	onMount(() => {
		if (auth.isAuthenticated) {
			loadTranscripts(1);
		} else {
			isLoadingList = false;
		}
	});

	function handlePrevPage() {
		if (pagination.page > 1 && !isLoadingList) {
			loadTranscripts(pagination.page - 1);
		}
	}

	function handleNextPage() {
		if (pagination.page < pagination.totalPages && !isLoadingList) {
			loadTranscripts(pagination.page + 1);
		}
	}
</script>

<svelte:head>
	<title>Dashboard Transkrip — Kapsel AI Engineering</title>
</svelte:head>

<div class="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
	{#if auth.isAuthenticated && auth.user}
		<div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
			<div>
				<h1 class="text-2xl font-bold tracking-tight text-gray-900">Dashboard Transkrip</h1>
				<p class="mt-1 text-sm text-gray-500">
					Kelola transkrip rapat Anda dan ekstrak User Stories serta Acceptance Criteria dengan AI.
				</p>
			</div>
			<div class="flex items-center gap-3">
				<button
					type="button"
					onclick={() => (showCreateForm = !showCreateForm)}
					class="inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-none"
				>
					{showCreateForm ? 'Tutup Form' : '+ Tambah Transkrip'}
				</button>
			</div>
		</div>

		{#if showCreateForm}
			<TranscriptSubmitForm
				onCreated={async () => {
					showCreateForm = false;
					await loadTranscripts(1);
				}}
				onCancel={() => (showCreateForm = false)}
			/>
		{/if}

		{#if listError}
			<div
				class="flex flex-col items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 sm:flex-row sm:items-center"
				role="alert"
			>
				<span>{listError}</span>
				<button
					type="button"
					onclick={() => loadTranscripts(pagination.page)}
					class="rounded-lg bg-red-100 px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-200"
				>
					Coba Lagi
				</button>
			</div>
		{/if}

		<div class="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-xs">
			{#if isLoadingList}
				<div class="divide-y divide-gray-100 p-6">
					{#each [1, 2, 3] as row (row)}
						<div class="flex animate-pulse items-center justify-between py-4">
							<div class="space-y-2">
								<div class="h-4 w-56 rounded bg-gray-200"></div>
								<div class="h-3 w-36 rounded bg-gray-100"></div>
							</div>
							<div class="h-6 w-20 rounded-full bg-gray-200"></div>
						</div>
					{/each}
				</div>
			{:else if items.length === 0}
				<div class="px-6 py-16 text-center">
					<h2 class="text-base font-semibold text-gray-900">Belum ada transkrip</h2>
					<p class="mx-auto mt-1 max-w-md text-sm text-gray-500">
						Mulai dengan mengirimkan transkrip rapat pertama Anda untuk mengekstrak User Stories
						secara otomatis.
					</p>
					{#if !showCreateForm}
						<div class="mt-6">
							<button
								type="button"
								onclick={() => (showCreateForm = true)}
								class="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-blue-700"
							>
								+ Kirim Transkrip Pertama
							</button>
						</div>
					{/if}
				</div>
			{:else}
				<div class="overflow-x-auto">
					<table class="min-w-full divide-y divide-gray-200">
						<thead class="bg-gray-50">
							<tr>
								<th
									scope="col"
									class="px-6 py-3 text-left text-xs font-semibold tracking-wider text-gray-500 uppercase"
								>
									Transkrip
								</th>
								<th
									scope="col"
									class="px-6 py-3 text-left text-xs font-semibold tracking-wider text-gray-500 uppercase"
								>
									Status
								</th>
								<th
									scope="col"
									class="px-6 py-3 text-left text-xs font-semibold tracking-wider text-gray-500 uppercase"
								>
									User Stories
								</th>
								<th
									scope="col"
									class="px-6 py-3 text-left text-xs font-semibold tracking-wider text-gray-500 uppercase"
								>
									Dibuat
								</th>
								<th
									scope="col"
									class="px-6 py-3 text-left text-xs font-semibold tracking-wider text-gray-500 uppercase"
								>
									Diperbarui
								</th>
								<th scope="col" class="px-6 py-3 text-right text-xs font-semibold text-gray-500">
									Aksi
								</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-gray-100 bg-white">
							{#each items as item (item.id)}
								<tr class="transition-colors hover:bg-gray-50">
									<td class="px-6 py-4">
										<div class="text-sm font-medium text-gray-900">
											{item.original_filename || `Transkrip #${item.id}`}
										</div>
										<div class="text-xs text-gray-400">ID #{item.id}</div>
									</td>
									<td class="px-6 py-4 whitespace-nowrap">
										<StatusBadge status={item.status} />
									</td>
									<td class="px-6 py-4 text-sm whitespace-nowrap text-gray-700">
										{item.user_story_count} story
									</td>
									<td class="px-6 py-4 text-sm whitespace-nowrap text-gray-500">
										{formatDate(item.created_at)}
									</td>
									<td class="px-6 py-4 text-sm whitespace-nowrap text-gray-500">
										{formatDate(item.updated_at)}
									</td>
									<td class="px-6 py-4 text-right text-sm whitespace-nowrap">
										<a
											href={resolve('/transcripts/[id]', { id: String(item.id) })}
											class="font-medium text-blue-600 hover:text-blue-800 hover:underline"
										>
											Lihat Detail
										</a>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>

				{#if pagination.totalPages > 1}
					<div
						class="flex items-center justify-between border-t border-gray-200 bg-gray-50 px-6 py-3"
					>
						<p class="text-xs text-gray-600">
							Halaman <span class="font-semibold">{pagination.page}</span> dari
							<span class="font-semibold">{pagination.totalPages}</span>
							({pagination.total} transkrip)
						</p>
						<div class="flex items-center gap-2">
							<button
								type="button"
								onclick={handlePrevPage}
								disabled={pagination.page <= 1 || isLoadingList}
								class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
							>
								Sebelumnya
							</button>
							<button
								type="button"
								onclick={handleNextPage}
								disabled={pagination.page >= pagination.totalPages || isLoadingList}
								class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
							>
								Berikutnya
							</button>
						</div>
					</div>
				{/if}
			{/if}
		</div>
	{:else}
		<div class="py-20 text-center text-sm text-gray-500">Mengarahkan ke halaman masuk...</div>
	{/if}
</div>
