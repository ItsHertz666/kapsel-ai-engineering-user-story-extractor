<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { userStoriesApi, ApiError } from '$lib/api/client';
	import {
		VALID_USER_STORY_TRANSITIONS,
		type UserStory,
		type UserStoryStatus,
		type AcceptanceCriterion
	} from '$lib/types/transcript';
	import StatusBadge from '$lib/components/StatusBadge.svelte';

	let {
		story,
		index,
		onUpdated
	}: {
		story: UserStory;
		index: number;
		onUpdated: (updated: UserStory) => void;
	} = $props();

	// Content edit state
	let isEditingContent = $state(false);
	let editRole = $state('');
	let editFeature = $state('');
	let editBenefit = $state('');

	// Acceptance criteria edit state
	interface EditableAc {
		key: number;
		given: string;
		when: string;
		then: string;
	}
	let isEditingAc = $state(false);
	let editCriteria = $state<EditableAc[]>([]);
	let nextAcKey = 1;

	// Mutation status & feedback
	let isSavingContent = $state(false);
	let isUpdatingStatus = $state(false);
	let isSavingAc = $state(false);
	let errorMessage = $state<string | null>(null);
	let successMessage = $state<string | null>(null);

	const isBusy = $derived(isSavingContent || isUpdatingStatus || isSavingAc);
	const currentStatus = $derived<UserStoryStatus>(story.status || 'draft');
	const allowedTransitions = $derived(VALID_USER_STORY_TRANSITIONS[currentStatus] || []);
	const sortedCriteria = $derived<AcceptanceCriterion[]>(
		[...(story.acceptanceCriteria || [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
	);

	const STATUS_ACTION_LABELS: Record<UserStoryStatus, string> = {
		draft: 'Draft',
		edited: 'Tandai Diedit',
		approved: 'Setujui',
		rejected: 'Tolak'
	};

	function startEditContent() {
		errorMessage = null;
		successMessage = null;
		editRole = story.role;
		editFeature = story.feature;
		editBenefit = story.benefit;
		isEditingContent = true;
	}

	function cancelEditContent() {
		isEditingContent = false;
		errorMessage = null;
	}

	async function saveContent(event: SubmitEvent) {
		event.preventDefault();
		if (isBusy) return;

		errorMessage = null;
		successMessage = null;

		const role = editRole.trim();
		const feature = editFeature.trim();
		const benefit = editBenefit.trim();

		if (!role || !feature || !benefit) {
			errorMessage = 'Field Role, Feature, dan Benefit wajib diisi dan tidak boleh kosong.';
			return;
		}

		isSavingContent = true;
		try {
			const updated = await userStoriesApi.updateContent(story.id, { role, feature, benefit });
			onUpdated({
				...story,
				...updated,
				acceptanceCriteria: story.acceptanceCriteria
			});
			isEditingContent = false;
			successMessage = 'Perubahan User Story berhasil disimpan.';
		} catch (err: unknown) {
			if (err instanceof ApiError && err.status === 401) {
				await goto(resolve('/login'), { invalidateAll: true });
				return;
			}
			errorMessage = err instanceof Error ? err.message : 'Gagal menyimpan perubahan User Story.';
		} finally {
			isSavingContent = false;
		}
	}

	async function changeStatus(targetStatus: UserStoryStatus) {
		if (isBusy || targetStatus === currentStatus) return;

		errorMessage = null;
		successMessage = null;
		isUpdatingStatus = true;

		try {
			const updated = await userStoriesApi.updateStatus(story.id, { status: targetStatus });
			onUpdated({
				...story,
				...updated,
				acceptanceCriteria: story.acceptanceCriteria
			});
			successMessage = `Status User Story diperbarui menjadi "${targetStatus}".`;
		} catch (err: unknown) {
			if (err instanceof ApiError && err.status === 401) {
				await goto(resolve('/login'), { invalidateAll: true });
				return;
			}
			errorMessage = err instanceof Error ? err.message : 'Gagal memperbarui status User Story.';
		} finally {
			isUpdatingStatus = false;
		}
	}

	function startEditAc() {
		errorMessage = null;
		successMessage = null;
		if (sortedCriteria.length > 0) {
			editCriteria = sortedCriteria.map((c) => ({
				key: nextAcKey++,
				given: c.givenText,
				when: c.whenText,
				then: c.thenText
			}));
		} else {
			editCriteria = [{ key: nextAcKey++, given: '', when: '', then: '' }];
		}
		isEditingAc = true;
	}

	function cancelEditAc() {
		isEditingAc = false;
		errorMessage = null;
	}

	function addCriterionRow() {
		editCriteria = [...editCriteria, { key: nextAcKey++, given: '', when: '', then: '' }];
	}

	function removeCriterionRow(idx: number) {
		if (editCriteria.length <= 1) return;
		editCriteria = editCriteria.filter((_, i) => i !== idx);
	}

	function moveCriterionRow(idx: number, direction: -1 | 1) {
		const target = idx + direction;
		if (target < 0 || target >= editCriteria.length) return;
		const copy = [...editCriteria];
		const temp = copy[idx];
		copy[idx] = copy[target];
		copy[target] = temp;
		editCriteria = copy;
	}

	async function saveAcceptanceCriteria(event: SubmitEvent) {
		event.preventDefault();
		if (isBusy) return;

		errorMessage = null;
		successMessage = null;

		if (editCriteria.length === 0) {
			errorMessage = 'Minimal harus terdapat 1 Acceptance Criteria.';
			return;
		}

		const payload = [];
		for (let i = 0; i < editCriteria.length; i++) {
			const c = editCriteria[i];
			if (!c.given.trim() || !c.when.trim() || !c.then.trim()) {
				errorMessage = `Acceptance Criteria #${i + 1}: kolom Given, When, dan Then wajib diisi.`;
				return;
			}
			payload.push({
				given: c.given.trim(),
				when: c.when.trim(),
				then: c.then.trim(),
				sort_order: i + 1
			});
		}

		isSavingAc = true;
		try {
			const res = await userStoriesApi.replaceAcceptanceCriteria(story.id, payload);
			onUpdated({
				...story,
				status: story.status === 'draft' ? 'edited' : story.status,
				acceptanceCriteria: res.acceptance_criteria
			});
			isEditingAc = false;
			successMessage = 'Acceptance Criteria berhasil diperbarui.';
		} catch (err: unknown) {
			if (err instanceof ApiError && err.status === 401) {
				await goto(resolve('/login'), { invalidateAll: true });
				return;
			}
			errorMessage =
				err instanceof Error ? err.message : 'Gagal menyimpan perubahan Acceptance Criteria.';
		} finally {
			isSavingAc = false;
		}
	}
</script>

<article class="rounded-2xl border border-gray-200 bg-white p-6 shadow-xs">
	<div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4">
		<div class="flex items-center gap-2.5">
			<span
				class="inline-flex h-6 w-6 items-center justify-center rounded-md bg-blue-50 text-xs font-bold text-blue-700"
			>
				{index + 1}
			</span>
			<h3 class="text-sm font-semibold text-gray-900">User Story #{story.id}</h3>
			<StatusBadge status={story.status} />
		</div>

		<div class="flex flex-wrap items-center gap-2">
			{#each allowedTransitions as nextStatus (nextStatus)}
				<button
					type="button"
					onclick={() => changeStatus(nextStatus)}
					disabled={isBusy}
					class="rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 {nextStatus ===
					'approved'
						? 'border-green-200 bg-green-50 text-green-700 hover:bg-green-100'
						: nextStatus === 'rejected'
							? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
							: 'border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100'}"
				>
					{isUpdatingStatus ? 'Menyimpan...' : STATUS_ACTION_LABELS[nextStatus]}
				</button>
			{/each}

			{#if !isEditingContent}
				<button
					type="button"
					onclick={startEditContent}
					disabled={isBusy}
					class="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
				>
					Edit Story
				</button>
			{/if}
		</div>
	</div>

	{#if errorMessage}
		<div
			class="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700"
			role="alert"
		>
			{errorMessage}
		</div>
	{/if}

	{#if successMessage}
		<div
			class="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-xs text-green-700"
			role="status"
		>
			{successMessage}
		</div>
	{/if}

	<!-- User Story Content -->
	{#if isEditingContent}
		<form onsubmit={saveContent} novalidate class="mt-4 space-y-4">
			<div>
				<label for="story-role-{story.id}" class="block text-xs font-semibold text-gray-700">
					Sebagai (Role)
				</label>
				<input
					id="story-role-{story.id}"
					type="text"
					bind:value={editRole}
					disabled={isSavingContent}
					class="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
				/>
			</div>

			<div>
				<label for="story-feature-{story.id}" class="block text-xs font-semibold text-gray-700">
					Saya ingin (Feature)
				</label>
				<textarea
					id="story-feature-{story.id}"
					rows="2"
					bind:value={editFeature}
					disabled={isSavingContent}
					class="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
				></textarea>
			</div>

			<div>
				<label for="story-benefit-{story.id}" class="block text-xs font-semibold text-gray-700">
					Agar (Benefit)
				</label>
				<textarea
					id="story-benefit-{story.id}"
					rows="2"
					bind:value={editBenefit}
					disabled={isSavingContent}
					class="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
				></textarea>
			</div>

			<div class="flex items-center justify-end gap-2">
				<button
					type="button"
					onclick={cancelEditContent}
					disabled={isSavingContent}
					class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
				>
					Batal
				</button>
				<button
					type="submit"
					disabled={isSavingContent}
					class="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:bg-blue-400"
				>
					{isSavingContent ? 'Menyimpan...' : 'Simpan Perubahan'}
				</button>
			</div>
		</form>
	{:else}
		<div class="mt-4 space-y-2 text-sm text-gray-800">
			<p>
				<span class="font-semibold text-gray-500">Sebagai</span>
				<span class="font-medium text-gray-900">{story.role}</span>,
			</p>
			<p>
				<span class="font-semibold text-gray-500">saya ingin</span>
				<span class="text-gray-900">{story.feature}</span>,
			</p>
			<p>
				<span class="font-semibold text-gray-500">agar</span>
				<span class="text-gray-900">{story.benefit}</span>.
			</p>
		</div>
	{/if}

	<!-- Acceptance Criteria Section -->
	<div class="mt-6 border-t border-gray-100 pt-4">
		<div class="flex items-center justify-between gap-2">
			<h4 class="text-xs font-semibold tracking-wider text-gray-500 uppercase">
				Acceptance Criteria ({sortedCriteria.length})
			</h4>
			{#if !isEditingAc}
				<button
					type="button"
					onclick={startEditAc}
					disabled={isBusy}
					class="text-xs font-medium text-blue-600 hover:text-blue-800 hover:underline disabled:opacity-50"
				>
					Kelola Criteria
				</button>
			{/if}
		</div>

		{#if isEditingAc}
			<form onsubmit={saveAcceptanceCriteria} novalidate class="mt-3 space-y-4">
				{#each editCriteria as item, idx (item.key)}
					<div class="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-4">
						<div class="flex items-center justify-between">
							<span class="text-xs font-semibold text-gray-700">Criteria #{idx + 1}</span>
							<div class="flex items-center gap-1.5">
								<button
									type="button"
									onclick={() => moveCriterionRow(idx, -1)}
									disabled={idx === 0 || isSavingAc}
									class="rounded border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-600 hover:bg-gray-100 disabled:opacity-40"
									aria-label="Pindah ke atas"
								>
									↑
								</button>
								<button
									type="button"
									onclick={() => moveCriterionRow(idx, 1)}
									disabled={idx === editCriteria.length - 1 || isSavingAc}
									class="rounded border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-600 hover:bg-gray-100 disabled:opacity-40"
									aria-label="Pindah ke bawah"
								>
									↓
								</button>
								<button
									type="button"
									onclick={() => removeCriterionRow(idx)}
									disabled={editCriteria.length <= 1 || isSavingAc}
									class="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-40"
								>
									Hapus
								</button>
							</div>
						</div>

						<div>
							<label
								for="ac-given-{story.id}-{item.key}"
								class="block text-xs font-medium text-gray-600"
							>
								Given
							</label>
							<input
								id="ac-given-{story.id}-{item.key}"
								type="text"
								bind:value={item.given}
								disabled={isSavingAc}
								class="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none"
							/>
						</div>

						<div>
							<label
								for="ac-when-{story.id}-{item.key}"
								class="block text-xs font-medium text-gray-600"
							>
								When
							</label>
							<input
								id="ac-when-{story.id}-{item.key}"
								type="text"
								bind:value={item.when}
								disabled={isSavingAc}
								class="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none"
							/>
						</div>

						<div>
							<label
								for="ac-then-{story.id}-{item.key}"
								class="block text-xs font-medium text-gray-600"
							>
								Then
							</label>
							<input
								id="ac-then-{story.id}-{item.key}"
								type="text"
								bind:value={item.then}
								disabled={isSavingAc}
								class="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-900 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none"
							/>
						</div>
					</div>
				{/each}

				<div class="flex flex-wrap items-center justify-between gap-2 pt-1">
					<button
						type="button"
						onclick={addCriterionRow}
						disabled={isSavingAc}
						class="rounded-lg border border-dashed border-blue-300 bg-blue-50/50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
					>
						+ Tambah Criteria
					</button>

					<div class="flex items-center gap-2">
						<button
							type="button"
							onclick={cancelEditAc}
							disabled={isSavingAc}
							class="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
						>
							Batal
						</button>
						<button
							type="submit"
							disabled={isSavingAc}
							class="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:bg-blue-400"
						>
							{isSavingAc ? 'Menyimpan...' : 'Simpan Criteria'}
						</button>
					</div>
				</div>
			</form>
		{:else if sortedCriteria.length === 0}
			<p class="mt-2 text-xs text-gray-400">Belum ada Acceptance Criteria.</p>
		{:else}
			<ol class="mt-3 space-y-2.5">
				{#each sortedCriteria as ac, acIdx (ac.id)}
					<li class="rounded-xl border border-gray-100 bg-gray-50 p-3 text-xs text-gray-700">
						<div class="mb-1 font-semibold text-gray-500">Criteria #{acIdx + 1}</div>
						<div><span class="font-semibold text-gray-900">Given:</span> {ac.givenText}</div>
						<div><span class="font-semibold text-gray-900">When:</span> {ac.whenText}</div>
						<div><span class="font-semibold text-gray-900">Then:</span> {ac.thenText}</div>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
</article>
