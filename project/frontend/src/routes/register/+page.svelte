<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { authApi } from '$lib/api/client';
	import { getAuthContext } from '$lib/stores/auth.svelte';

	const auth = getAuthContext();

	let email = $state('');
	let password = $state('');
	let confirmPassword = $state('');
	let clientError = $state<string | null>(null);
	let isSubmitting = $state(false);

	function validate(): boolean {
		clientError = null;
		const trimmedEmail = email.trim();

		if (!trimmedEmail) {
			clientError = 'Email wajib diisi.';
			return false;
		}

		if (trimmedEmail.length > 255) {
			clientError = 'Email tidak boleh lebih dari 255 karakter.';
			return false;
		}

		// Email format validation matching backend expectation
		const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
		if (!emailPattern.test(trimmedEmail)) {
			clientError = 'Format email tidak valid.';
			return false;
		}

		if (!password) {
			clientError = 'Password wajib diisi.';
			return false;
		}

		if (password.length < 8) {
			clientError = 'Password minimal harus 8 karakter.';
			return false;
		}

		if (password.length > 128) {
			clientError = 'Password maksimal 128 karakter.';
			return false;
		}

		if (password !== confirmPassword) {
			clientError = 'Konfirmasi password tidak cocok.';
			return false;
		}

		return true;
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();

		if (isSubmitting || auth.isLoading) return;
		if (!validate()) return;

		isSubmitting = true;
		clientError = null;
		auth.clearError();

		try {
			// Strict contract: only send email and password. No extra/role fields.
			await authApi.register({
				email: email.trim(),
				password
			});

			// Registration successful. Do not assume automatic session.
			// Redirect to login page with registered query param.
			await goto(resolve('/login?registered=true'));
		} catch (err: unknown) {
			clientError = err instanceof Error ? err.message : 'Terjadi kesalahan saat pendaftaran.';
		} finally {
			isSubmitting = false;
		}
	}
</script>

<svelte:head>
	<title>Daftar Akun — Kapsel AI Engineering</title>
</svelte:head>

<div class="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12 sm:px-6 lg:px-8">
	<div class="w-full max-w-md space-y-8 rounded-2xl border border-gray-200 bg-white p-8 shadow-sm">
		<div class="text-center">
			<h1 class="text-3xl font-extrabold tracking-tight text-gray-900">Kapsel</h1>
			<p class="mt-2 text-sm text-gray-600">Buat akun baru untuk mulai menggunakan platform</p>
		</div>

		{#if clientError}
			<div
				class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700"
				role="alert"
				aria-live="assertive"
			>
				{clientError}
			</div>
		{/if}

		<form class="mt-8 space-y-6" onsubmit={handleSubmit} novalidate>
			<div class="space-y-4">
				<div>
					<label for="email" class="block text-sm font-medium text-gray-700"> Email </label>
					<div class="mt-1">
						<input
							id="email"
							name="email"
							type="email"
							autocomplete="email"
							required
							maxlength="255"
							bind:value={email}
							disabled={isSubmitting || auth.isLoading}
							class="block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-gray-100 sm:text-sm"
							placeholder="nama@perusahaan.com"
						/>
					</div>
				</div>

				<div>
					<label for="password" class="block text-sm font-medium text-gray-700"> Password </label>
					<div class="mt-1">
						<input
							id="password"
							name="password"
							type="password"
							autocomplete="new-password"
							required
							minlength="8"
							maxlength="128"
							bind:value={password}
							disabled={isSubmitting || auth.isLoading}
							class="block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-gray-100 sm:text-sm"
							placeholder="Minimal 8 karakter"
						/>
					</div>
				</div>

				<div>
					<label for="confirm-password" class="block text-sm font-medium text-gray-700">
						Konfirmasi Password
					</label>
					<div class="mt-1">
						<input
							id="confirm-password"
							name="confirm-password"
							type="password"
							autocomplete="new-password"
							required
							minlength="8"
							maxlength="128"
							bind:value={confirmPassword}
							disabled={isSubmitting || auth.isLoading}
							class="block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-gray-100 sm:text-sm"
							placeholder="Ulangi password"
						/>
					</div>
				</div>
			</div>

			<div>
				<button
					type="submit"
					disabled={isSubmitting || auth.isLoading}
					class="flex w-full justify-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:bg-blue-400"
				>
					{#if isSubmitting || auth.isLoading}
						<span class="inline-flex items-center gap-2">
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
							Mendaftarkan...
						</span>
					{:else}
						Daftar
					{/if}
				</button>
			</div>
		</form>

		<div class="text-center text-sm text-gray-600">
			Sudah memiliki akun?
			<a
				href={resolve('/login')}
				class="font-medium text-blue-600 hover:text-blue-500 hover:underline"
			>
				Masuk di sini
			</a>
		</div>
	</div>
</div>
