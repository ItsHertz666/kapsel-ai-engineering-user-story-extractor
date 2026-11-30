<script lang="ts">
	import type { TranscriptStatus, UserStoryStatus } from '$lib/types/transcript';

	let {
		status
	}: {
		status: TranscriptStatus | UserStoryStatus | null | undefined;
	} = $props();

	const STATUS_STYLES: Record<string, { label: string; classes: string }> = {
		queued: {
			label: 'Menunggu',
			classes: 'bg-gray-100 text-gray-700 ring-gray-500/20'
		},
		processing: {
			label: 'Memproses',
			classes: 'bg-blue-50 text-blue-700 ring-blue-600/20'
		},
		completed: {
			label: 'Selesai',
			classes: 'bg-green-50 text-green-700 ring-green-600/20'
		},
		failed: {
			label: 'Gagal',
			classes: 'bg-red-50 text-red-700 ring-red-600/20'
		},
		draft: {
			label: 'Draft',
			classes: 'bg-gray-100 text-gray-700 ring-gray-500/20'
		},
		edited: {
			label: 'Diedit',
			classes: 'bg-amber-50 text-amber-800 ring-amber-600/20'
		},
		approved: {
			label: 'Disetujui',
			classes: 'bg-green-50 text-green-700 ring-green-600/20'
		},
		rejected: {
			label: 'Ditolak',
			classes: 'bg-red-50 text-red-700 ring-red-600/20'
		}
	};

	const config = $derived(
		(status && STATUS_STYLES[status]) || {
			label: status || 'Tidak diketahui',
			classes: 'bg-gray-100 text-gray-600 ring-gray-500/20'
		}
	);
</script>

<span
	class="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset {config.classes}"
>
	{config.label}
</span>
