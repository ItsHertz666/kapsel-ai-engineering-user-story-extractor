import {
	test,
	expect,
	gotoReady,
	createTranscriptViaApi,
	getCsrfToken,
	seedStory,
	getPersistedStory,
	FRONTEND_ORIGIN,
	type TestUser
} from './support/fixtures';

const SECRET_A = 'RAHASIA-USER-A: rencana akuisisi perusahaan kompetitor kuartal depan.';

async function expectNoAccess(
	attacker: TestUser,
	victimTranscriptId: number,
	victimStoryId: number
): Promise<void> {
	const { page, request } = attacker;

	// Direct URL navigation
	await gotoReady(page, `/transcripts/${victimTranscriptId}`);
	await expect(page.getByRole('heading', { name: 'Transkrip Tidak Ditemukan' })).toBeVisible();
	await expect(page.locator('body')).not.toContainText(SECRET_A);

	// Direct API read
	const read = await request.get(`/api/transcripts/${victimTranscriptId}`);
	expect(read.status()).toBe(404);
	expect(await read.text()).not.toContain(SECRET_A);

	// Mutations with the attacker's own valid CSRF token
	const csrf = await getCsrfToken(request);
	const headers = { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf };

	const edit = await request.patch(`/api/user-stories/${victimStoryId}`, {
		headers,
		data: { role: 'Penyusup' }
	});
	expect(edit.status()).toBe(404);

	const status = await request.patch(`/api/user-stories/${victimStoryId}/status`, {
		headers,
		data: { status: 'rejected' }
	});
	expect(status.status()).toBe(404);

	const criteria = await request.put(`/api/user-stories/${victimStoryId}/acceptance-criteria`, {
		headers,
		data: { acceptance_criteria: [{ given: 'X', when: 'Y', then: 'Z', sort_order: 1 }] }
	});
	expect(criteria.status()).toBe(404);

	const process = await request.post(`/api/transcripts/${victimTranscriptId}/process`, { headers });
	expect(process.status()).toBe(404);

	// Dashboard listing never includes the victim's transcript
	const list = await request.get('/api/transcripts?page=1&limit=100');
	const body = (await list.json()) as { items: Array<{ id: number }> };
	expect(body.items.map((i) => i.id)).not.toContain(victimTranscriptId);
}

test.describe('Cross-user ownership isolation', () => {
	test('User B and Admin cannot read or modify User A resources', async ({ makeUser }) => {
		const userA = await makeUser('owner-a');
		const userB = await makeUser('owner-b');
		const admin = await makeUser('owner-admin', 'admin');

		const transcriptA = await createTranscriptViaApi(userA.request, SECRET_A, 'milik-user-a.txt');
		const storyA = seedStory(userA, transcriptA);
		const transcriptB = await createTranscriptViaApi(
			userB.request,
			'Transkrip milik User B.',
			'milik-user-b.txt'
		);

		await test.step('User A can access their own transcript', async () => {
			await gotoReady(userA.page, `/transcripts/${transcriptA}`);
			await expect(userA.page.getByRole('heading', { name: 'milik-user-a.txt' })).toBeVisible();
			await userA.page.getByRole('button', { name: 'Tampilkan Teks Transkrip' }).click();
			await expect(userA.page.getByText(SECRET_A)).toBeVisible();
		});

		await test.step('User B can access their own transcript and dashboard', async () => {
			await gotoReady(userB.page, `/transcripts/${transcriptB}`);
			await expect(userB.page.getByRole('heading', { name: 'milik-user-b.txt' })).toBeVisible();

			await gotoReady(userB.page, '/');
			await expect(userB.page.locator('tbody tr', { hasText: 'milik-user-b.txt' })).toHaveCount(1);
			await expect(userB.page.locator('body')).not.toContainText('milik-user-a.txt');
		});

		await test.step('User B is denied access to User A resources', async () => {
			await expectNoAccess(userB, transcriptA, storyA);
		});

		await test.step('Admin is denied access through normal application endpoints', async () => {
			await expect(admin.role).toBe('admin');
			await gotoReady(admin.page, '/');
			await expect(admin.page.getByText('Belum ada transkrip')).toBeVisible();
			await expectNoAccess(admin, transcriptA, storyA);
		});

		await test.step('User A data is unchanged after unauthorized attempts', async () => {
			const persisted = getPersistedStory(userA, storyA);
			expect(persisted.role).toBe('Kepala HR');
			expect(persisted.status).toBe('draft');
			expect(persisted.acceptanceCriteria).toHaveLength(2);
		});
	});
});
