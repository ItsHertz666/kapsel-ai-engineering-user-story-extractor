import {
	test,
	expect,
	gotoReady,
	createTranscriptViaApi,
	getCsrfToken,
	seedStory,
	getPersistedStory,
	FRONTEND_ORIGIN
} from './support/fixtures';

test.describe('User Story & Acceptance Criteria management', () => {
	test('edit content, transition status, and manage acceptance criteria with persistence', async ({
		makeUser
	}) => {
		const user = await makeUser('stories');
		const { page, request } = user;

		const transcriptId = await createTranscriptViaApi(
			request,
			'Rapat HR: kepala HR ingin melihat rekap kehadiran bulanan.',
			'rapat-hr-e2e.txt'
		);
		const storyId = seedStory(user, transcriptId);

		await gotoReady(page, `/transcripts/${transcriptId}`);
		const card = page.locator('article', { hasText: `User Story #${storyId}` });
		await expect(card).toBeVisible();
		await expect(card).toContainText('Kepala HR');
		await expect(card.getByText('Draft', { exact: true })).toBeVisible();

		await test.step('invalid edit is rejected and unsaved values are discarded', async () => {
			await card.getByRole('button', { name: 'Edit Story' }).click();
			await card.getByLabel('Sebagai (Role)').fill('   ');
			await card.getByRole('button', { name: 'Simpan Perubahan' }).click();
			await expect(card.getByRole('alert')).toContainText('wajib diisi');

			await card.getByRole('button', { name: 'Batal' }).click();
			await expect(card).toContainText('Kepala HR');

			const persisted = getPersistedStory(user, storyId);
			expect(persisted.role).toBe('Kepala HR');
			expect(persisted.status).toBe('draft');
		});

		await test.step('edit role, feature, and benefit', async () => {
			await card.getByRole('button', { name: 'Edit Story' }).click();
			await card.getByLabel('Sebagai (Role)').fill('Manajer HR Senior');
			await card
				.getByLabel('Saya ingin (Feature)')
				.fill('mengunduh rekap kehadiran per departemen');
			await card.getByLabel('Agar (Benefit)').fill('menyusun laporan payroll lebih cepat');
			await card.getByRole('button', { name: 'Simpan Perubahan' }).click();

			await expect(card.getByRole('status')).toContainText('berhasil disimpan');
			await expect(card).toContainText('Manajer HR Senior');
			await expect(card).toContainText('mengunduh rekap kehadiran per departemen');
			await expect(card).toContainText('menyusun laporan payroll lebih cepat');
			await expect(card.getByText('Diedit', { exact: true })).toBeVisible();

			const persisted = getPersistedStory(user, storyId);
			expect(persisted.role).toBe('Manajer HR Senior');
			expect(persisted.feature).toBe('mengunduh rekap kehadiran per departemen');
			expect(persisted.benefit).toBe('menyusun laporan payroll lebih cepat');
			expect(persisted.status).toBe('edited');
		});

		await test.step('valid status transition edited → approved', async () => {
			await expect(card.getByRole('button', { name: 'Tandai Diedit' })).toHaveCount(0);
			await card.getByRole('button', { name: 'Setujui' }).click();

			await expect(card.getByText('Disetujui', { exact: true })).toBeVisible();
			await expect(card.getByRole('button', { name: 'Setujui' })).toHaveCount(0);
			await expect(card.getByRole('button', { name: 'Tandai Diedit' })).toBeVisible();
			await expect(card.getByRole('button', { name: 'Tolak' })).toBeVisible();
			expect(getPersistedStory(user, storyId).status).toBe('approved');
		});

		await test.step('invalid status transition is rejected by the backend', async () => {
			await expect(card.getByRole('button', { name: 'Draft' })).toHaveCount(0);
			const csrf = await getCsrfToken(request);
			const res = await request.patch(`/api/user-stories/${storyId}/status`, {
				headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf },
				data: { status: 'draft' }
			});
			expect(res.status()).toBe(400);
			expect(((await res.json()) as { error: string }).error).toContain(
				'Invalid status transition'
			);
			expect(getPersistedStory(user, storyId).status).toBe('approved');
		});

		await test.step('add, edit, reorder, remove, and save acceptance criteria', async () => {
			await card.getByRole('button', { name: 'Kelola Criteria' }).click();
			const given = card.getByLabel('Given', { exact: true });
			const when = card.getByLabel('When', { exact: true });
			const then = card.getByLabel('Then', { exact: true });
			await expect(given).toHaveCount(2);

			// Edit criterion #1
			await given.nth(0).fill('G1-edited kepala HR sudah login');

			// Add criterion #3
			await card.getByRole('button', { name: '+ Tambah Criteria' }).click();
			await expect(given).toHaveCount(3);
			await given.nth(2).fill('G3 periode sudah ditutup');
			await when.nth(2).fill('W3 menekan unduh');
			await then.nth(2).fill('T3 file rekap terunduh');

			// Move #3 up → order: #1, #3, #2
			await card.getByRole('button', { name: 'Pindah ke atas' }).nth(2).click();
			await expect(given.nth(1)).toHaveValue('G3 periode sudah ditutup');
			await expect(given.nth(2)).toHaveValue('G2 data kehadiran tersedia');

			// Remove the last criterion (#2)
			await card.getByRole('button', { name: 'Hapus' }).nth(2).click();
			await expect(given).toHaveCount(2);

			await card.getByRole('button', { name: 'Simpan Criteria' }).click();
			await expect(card.getByRole('status')).toContainText(
				'Acceptance Criteria berhasil diperbarui'
			);

			const items = card.locator('ol > li');
			await expect(items).toHaveCount(2);
			await expect(items.nth(0)).toContainText('G1-edited kepala HR sudah login');
			await expect(items.nth(1)).toContainText('G3 periode sudah ditutup');
			await expect(card).not.toContainText('G2 data kehadiran tersedia');

			const persisted = getPersistedStory(user, storyId);
			expect(persisted.acceptanceCriteria.map((c) => c.givenText)).toEqual([
				'G1-edited kepala HR sudah login',
				'G3 periode sudah ditutup'
			]);
			expect(persisted.acceptanceCriteria.map((c) => c.sortOrder)).toEqual([1, 2]);
			expect(persisted.status).toBe('approved');
		});

		await test.step('reload shows persisted changes', async () => {
			await page.reload();
			await page.waitForLoadState('networkidle');
			const reloaded = page.locator('article', { hasText: `User Story #${storyId}` });
			await expect(reloaded).toContainText('Manajer HR Senior');
			await expect(reloaded.getByText('Disetujui', { exact: true })).toBeVisible();
			const items = reloaded.locator('ol > li');
			await expect(items).toHaveCount(2);
			await expect(items.nth(0)).toContainText('G1-edited kepala HR sudah login');
			await expect(items.nth(1)).toContainText('G3 periode sudah ditutup');
		});

		await test.step('removing the final criterion is prevented', async () => {
			const reloaded = page.locator('article', { hasText: `User Story #${storyId}` });
			await reloaded.getByRole('button', { name: 'Kelola Criteria' }).click();
			await reloaded.getByRole('button', { name: 'Hapus' }).nth(1).click();
			await expect(reloaded.getByRole('button', { name: 'Hapus' })).toHaveCount(1);
			await expect(reloaded.getByRole('button', { name: 'Hapus' })).toBeDisabled();
			await reloaded.getByRole('button', { name: 'Batal' }).click();
			expect(getPersistedStory(user, storyId).acceptanceCriteria).toHaveLength(2);
		});
	});
});
