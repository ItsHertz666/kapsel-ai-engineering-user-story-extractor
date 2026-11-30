import { test, expect, gotoReady, HEX64 } from '../support/fixtures';
import { runFixture, type FixtureEnvCheck, type FixtureStory } from '../support/backend';

/**
 * LIVE OpenRouter integration suite (opt-in: `bun run test:e2e:ai`).
 * - No mocking: the real backend calls the configured OpenRouter model.
 * - Exactly one extraction request; no automatic retries (retries: 0 globally).
 * - Secret values are never printed; only configuration presence is checked.
 */
const env = runFixture<FixtureEnvCheck>('check');
const missing = [
	!env.hasOpenRouterKey ? 'OPENROUTER_API_KEY' : null,
	!env.hasOpenRouterModel ? 'OPENROUTER_MODEL' : null
].filter(Boolean);

const CONTROLLED_TRANSCRIPT = `Rapat perencanaan Sistem Reservasi Klinik Sehat Bersama.
Dokter Rina: Pasien sering antre lama. Pasien harus bisa membuat janji temu online dengan memilih dokter dan jadwal yang tersedia.
Budi (admin klinik): Saya perlu mengatur jadwal praktik dokter setiap minggu supaya jadwal di sistem selalu sesuai.
Dokter Rina: Saya juga ingin melihat daftar pasien yang sudah membuat janji untuk hari ini agar bisa bersiap sebelum praktik.
Budi: Pasien juga harus bisa membatalkan janji temu paling lambat satu hari sebelumnya agar slot bisa dipakai pasien lain.
Manajer: Untuk notifikasi WhatsApp dan pembayaran online kita tunda dulu, belum prioritas.
Semua setuju dengan kebutuhan di atas.`;

test.describe('Live OpenRouter AI extraction', () => {
	test.skip(
		missing.length > 0,
		`Skipped: ${missing.join(' and ')} not configured in project/backend/.env (values are never printed).`
	);

	test('extracts and persists multiple User Stories with Acceptance Criteria', async ({
		makeUser
	}) => {
		expect(env.database).toBe('kapsel_test');
		const user = await makeUser('ai-live');
		const { page } = user;

		await gotoReady(page, '/');
		await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
		await page.getByLabel('Nama File / Judul').fill('rapat-klinik-ai-live.txt');
		await page.getByLabel('Isi Transkrip Rapat').fill(CONTROLLED_TRANSCRIPT);
		await page.getByRole('button', { name: 'Simpan & Buka Detail' }).click();
		await expect(page).toHaveURL(/\/transcripts\/\d+$/);
		const transcriptId = Number(page.url().split('/').pop());
		await page.waitForLoadState('networkidle');

		const processRequest = page.waitForRequest(
			(r) => r.url().endsWith(`/api/transcripts/${transcriptId}/process`) && r.method() === 'POST'
		);
		const processResponse = page.waitForResponse(
			(r) => r.url().endsWith(`/api/transcripts/${transcriptId}/process`),
			{ timeout: 240_000 }
		);

		await page.getByRole('button', { name: 'Proses dengan AI' }).click();
		await expect(page.getByRole('button', { name: 'Memproses AI...' })).toBeDisabled();

		const req = await processRequest;
		expect(req.headers()['x-csrf-token'] ?? '').toMatch(HEX64);

		const res = await processResponse;
		expect(res.status(), 'Live extraction request must succeed (no automatic retry).').toBe(200);
		const body = (await res.json()) as {
			id: number;
			run_id: number;
			run_number: number;
			status: string;
			user_stories_count: number;
			attempts_count: number;
			total_prompt_tokens: number | null;
			total_completion_tokens: number | null;
			total_tokens: number | null;
			estimated_cost_usd: number | null;
		};
		expect(body.id).toBe(transcriptId);
		expect(body.status).toBe('completed');
		expect(body.user_stories_count).toBeGreaterThanOrEqual(2);

		await expect(page.getByRole('status').filter({ hasText: 'Ekstraksi AI selesai' })).toBeVisible({
			timeout: 30_000
		});

		const cards = page.locator('article');
		await expect(cards).toHaveCount(body.user_stories_count);
		for (let i = 0; i < body.user_stories_count; i++) {
			await expect(cards.nth(i).locator('ol > li').first()).toBeVisible();
		}

		const persisted = runFixture<{ transcriptStatus: string | null; stories: FixtureStory[] }>(
			'list-stories',
			user.email,
			String(transcriptId)
		);
		expect(persisted.transcriptStatus).toBe('completed');
		expect(persisted.stories.length).toBe(body.user_stories_count);
		for (const story of persisted.stories) {
			expect(story.role.trim().length).toBeGreaterThan(0);
			expect(story.feature.trim().length).toBeGreaterThan(0);
			expect(story.acceptanceCriteria.length).toBeGreaterThanOrEqual(1);
		}

		// Internal prompts / provider details must not be exposed in the UI
		const bodyText = await page.locator('body').innerText();
		expect(bodyText).not.toContain('System Analyst profesional');
		expect(bodyText).not.toMatch(/openrouter|OPENROUTER_API_KEY/i);
	});
});
