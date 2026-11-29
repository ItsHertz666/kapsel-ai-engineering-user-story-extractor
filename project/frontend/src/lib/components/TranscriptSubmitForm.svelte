<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { transcriptsApi, ApiError } from '$lib/api/client';

	let {
		onCreated,
		onCancel
	}: {
		onCreated?: (id: number) => Promise<void> | void;
		onCancel?: () => void;
	} = $props();

	let originalFilename = $state('');
	let rawText = $state('');
	let errorMessage = $state<string | null>(null);
	let isSubmitting = $state(false);
	let isReadingFile = $state(false);

	async function handleFileChange(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;

		errorMessage = null;
		isReadingFile = true;

		try {
			const content = await file.text();
			if (!content.trim()) {
				errorMessage = 'File yang dipilih kosong. Pastikan file berisi teks transkrip.';
				return;
			}
			rawText = content;
			originalFilename = file.name;
		} catch {
			errorMessage = 'Gagal membaca file lokal. Silakan tempel teks transkrip secara manual.';
		} finally {
			isReadingFile = false;
			input.value = '';
		}
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (isSubmitting || isReadingFile) return;

		errorMessage = null;
		const trimmedText = rawText.trim();
		const trimmedFilename = originalFilename.trim();

		if (!trimmedText) {
			errorMessage = 'Teks transkrip wajib diisi dan tidak boleh kosong.';
			return;
		}

		isSubmitting = true;

		try {
			const created = await transcriptsApi.create({
				raw_text: trimmedText,
				original_filename: trimmedFilename.length > 0 ? trimmedFilename : null
			});

			if (onCreated) {
				await onCreated(created.id);
			}

			await goto(resolve('/transcripts/[id]', { id: String(created.id) }));
		} catch (err: unknown) {
			if (err instanceof ApiError && err.status === 401) {
				await goto(resolve('/login'), { invalidateAll: true });
				return;
			}
			errorMessage =
				err instanceof Error ? err.message : 'Gagal menyimpan transkrip. Silakan coba lagi.';
		} finally {
			isSubmitting = false;
		}
	}
</script>

<form
	onsubmit={handleSubmit}
	novalidate
	class="space-y-5 rounded-2xl border border-gray-200 bg-white p-6 shadow-xs"
>
	<div class="flex items-start justify-between gap-4 border-b border-gray-100 pb-4">
		<div>
			<h2 class="text-lg font-semibold text-gray-900">Kirim Transkrip Rapat Baru</h2>
			<p class="mt-1 text-sm text-gray-500">
				Tempel teks transkrip rapat atau muat dari file teks lokal (`.txt`, `.md`).
			</p>
		</div>
		{#if onCancel}
			<button
				type="button"
				onclick={onCancel}
				disabled={isSubmitting}
				class="rounded-lg px-2.5 py-1 text-xs font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50"
			>
				Tutup
			</button>
		{/if}
	</div>

	{#if errorMessage}
		<div
			class="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700"
			role="alert"
			aria-live="assertive"
		>
			{errorMessage}
		</div>
	{/if}

	<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
		<div>
			<label for="original-filename" class="block text-sm font-medium text-gray-700">
				Nama File / Judul <span class="font-normal text-gray-400">(opsional)</span>
			</label>
			<input
				id="original-filename"
				name="original_filename"
				type="text"
				bind:value={originalFilename}
				disabled={isSubmitting || isReadingFile}
				placeholder="contoh: rapat-sprint-1.txt"
				class="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
			/>
		</div>

		<div>
			<label for="transcript-file" class="block text-sm font-medium text-gray-700">
				Muat dari File Lokal <span class="font-normal text-gray-400">(.txt, .md)</span>
			</label>
			<input
				id="transcript-file"
				type="file"
				accept=".txt,.md,text/plain,text/markdown"
				onchange={handleFileChange}
				disabled={isSubmitting || isReadingFile}
				class="mt-1 block w-full cursor-pointer rounded-lg border border-gray-300 bg-gray-50 px-3 py-1.5 text-sm text-gray-700 file:mr-3 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:py-1 file:text-xs file:font-semibold file:text-blue-700 hover:file:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
			/>
		</div>
	</div>

	<div>
		<label for="raw-text" class="block text-sm font-medium text-gray-700">
			Isi Transkrip Rapat <span class="text-red-500">*</span>
		</label>
		<textarea
			id="raw-text"
			name="raw_text"
			rows="8"
			required
			bind:value={rawText}
			disabled={isSubmitting || isReadingFile}
			placeholder="Tempel percakapan rapat atau catatan kebutuhan sistem di sini..."
			class="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
		></textarea>
		<p class="mt-1 text-xs text-gray-500">
			{rawText.trim().length.toLocaleString('id-ID')} karakter
		</p>
	</div>

	<div class="flex items-center justify-end gap-3 pt-2">
		{#if onCancel}
			<button
				type="button"
				onclick={onCancel}
				disabled={isSubmitting}
				class="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
			>
				Batal
			</button>
		{/if}
		<button
			type="submit"
			disabled={isSubmitting || isReadingFile}
			class="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:bg-blue-400"
		>
			{#if isSubmitting}
				<svg
					class="h-4 w-4 animate-spin text-white"
					xmlns="http://www.w3.org/2000/svg"
					fill="none"
					viewBox="0 0 24 24"
				>
					<circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"
					></circle>
					<path
						class="opacity-75"
						fill="currentColor"
						d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
					></path>
				</svg>
				Menyimpan...
			{:else}
				Simpan & Buka Detail
			{/if}
		</button>
	</div>
</form>
