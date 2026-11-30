import {
	test,
	expect,
	gotoReady,
	getCsrfToken,
	countOwnTranscripts,
	createTranscriptViaApi,
	seedStory,
	getPersistedStory,
	FRONTEND_ORIGIN
} from './support/fixtures';

test.describe('CSRF enforcement & session security', () => {
	test('mutations require a valid, session-bound CSRF token', async ({ makeUser }) => {
		const userA = await makeUser('csrf-a');
		const userB = await makeUser('csrf-b');
		const { request } = userA;

		const transcriptId = await createTranscriptViaApi(request, 'Transkrip uji CSRF.', 'csrf.txt');
		const storyId = seedStory(userA, transcriptId);
		const baseline = await countOwnTranscripts(request);

		await test.step('missing CSRF token is rejected', async () => {
			const res = await request.post('/api/transcripts', {
				headers: { Origin: FRONTEND_ORIGIN },
				data: { raw_text: 'tanpa csrf' }
			});
			expect(res.status()).toBe(403);

			const patch = await request.patch(`/api/user-stories/${storyId}`, {
				headers: { Origin: FRONTEND_ORIGIN },
				data: { role: 'Tanpa CSRF' }
			});
			expect(patch.status()).toBe(403);
		});

		await test.step('invalid CSRF token is rejected', async () => {
			const res = await request.post('/api/transcripts', {
				headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': '0'.repeat(64) },
				data: { raw_text: 'csrf palsu' }
			});
			expect(res.status()).toBe(403);
		});

		await test.step("another user's CSRF token is rejected", async () => {
			const tokenB = await getCsrfToken(userB.request);
			const res = await request.post('/api/transcripts', {
				headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': tokenB },
				data: { raw_text: 'csrf milik user lain' }
			});
			expect(res.status()).toBe(403);
		});

		await test.step('rejected requests did not mutate data', async () => {
			expect(await countOwnTranscripts(request)).toBe(baseline);
			expect(getPersistedStory(userA, storyId).role).toBe('Kepala HR');
		});

		await test.step('valid CSRF token permits the authorized mutation', async () => {
			const csrf = await getCsrfToken(request);
			const res = await request.post('/api/transcripts', {
				headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf },
				data: { raw_text: 'csrf valid', original_filename: 'csrf-valid.txt' }
			});
			expect(res.status()).toBe(201);
			expect(await countOwnTranscripts(request)).toBe(baseline + 1);
		});
	});

	test('CSRF token is restored in memory after a full browser reload', async ({ makeUser }) => {
		const user = await makeUser('csrf-reload');
		const { page } = user;

		const firstFetch = page.waitForResponse((r) => r.url().endsWith('/api/csrf-token'));
		await gotoReady(page, '/');
		expect((await firstFetch).status()).toBe(200);

		const afterReload = page.waitForResponse((r) => r.url().endsWith('/api/csrf-token'));
		await page.reload();
		expect((await afterReload).status()).toBe(200);
		await page.waitForLoadState('networkidle');

		// A UI mutation after reload succeeds using the restored token
		await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
		await page.getByLabel('Isi Transkrip Rapat').fill('Transkrip setelah reload.');
		const created = page.waitForResponse(
			(r) => r.url().endsWith('/api/transcripts') && r.request().method() === 'POST'
		);
		await page.getByRole('button', { name: 'Simpan & Buka Detail' }).click();
		expect((await created).status()).toBe(201);
		await expect(page).toHaveURL(/\/transcripts\/\d+$/);

		const storage = await page.evaluate(() => ({
			local: Object.keys(window.localStorage),
			session: Object.keys(window.sessionStorage)
		}));
		expect(storage.local.filter((k) => /csrf|session|token/i.test(k))).toEqual([]);
		expect(storage.session.filter((k) => /csrf|session|token/i.test(k))).toEqual([]);
	});
});
