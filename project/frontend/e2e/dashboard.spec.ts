import {
	test,
	expect,
	gotoReady,
	createTranscriptViaApi,
	countOwnTranscripts,
	getCsrfToken,
	FRONTEND_ORIGIN
} from './support/fixtures';

test.describe('Dashboard & transcript submission', () => {
	test('empty dashboard, text submission, detail navigation, and dashboard refresh', async ({
		makeUser
	}) => {
		const user = await makeUser('dash-text');
		const { page } = user;
		const rawText = 'Rapat produk: admin ingin mengelola data karyawan agar data selalu mutakhir.';

		await gotoReady(page, '/');
		await expect(page.getByText('Belum ada transkrip')).toBeVisible();

		await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
		await page.getByLabel('Nama File / Judul').fill('rapat-teks-e2e.txt');
		await page.getByLabel('Isi Transkrip Rapat').fill(rawText);
		await page.getByRole('button', { name: 'Simpan & Buka Detail' }).click();

		await expect(page).toHaveURL(/\/transcripts\/\d+$/);
		await expect(page.getByRole('heading', { name: 'rapat-teks-e2e.txt' })).toBeVisible();
		await expect(page.getByText('Menunggu')).toBeVisible();
		await page.getByRole('button', { name: 'Tampilkan Teks Transkrip' }).click();
		await expect(page.getByText(rawText)).toBeVisible();

		await gotoReady(page, '/');
		const row = page.locator('tbody tr', { hasText: 'rapat-teks-e2e.txt' });
		await expect(row).toHaveCount(1);
		await expect(row).toContainText('Menunggu');
		await expect(row).toContainText('0 story');
		await expect(page.getByText('Belum ada transkrip')).toHaveCount(0);
	});

	test('.txt and .md browser file uploads preserve content and original filename', async ({
		makeUser
	}) => {
		const user = await makeUser('dash-files');
		const { page } = user;

		const files = [
			{
				name: 'notulen-sprint.txt',
				mimeType: 'text/plain',
				content: 'Notulen sprint.\nKasir ingin mencetak struk agar pelanggan menerima bukti bayar.'
			},
			{
				name: 'catatan-rapat.md',
				mimeType: 'text/markdown',
				content:
					'# Catatan Rapat\n\n- Manajer gudang ingin melihat stok harian agar tidak kehabisan barang.'
			}
		];

		for (const file of files) {
			await gotoReady(page, '/');
			await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
			await page.getByLabel('Muat dari File Lokal').setInputFiles({
				name: file.name,
				mimeType: file.mimeType,
				buffer: Buffer.from(file.content, 'utf8')
			});

			await expect(page.getByLabel('Isi Transkrip Rapat')).toHaveValue(file.content);
			await expect(page.getByLabel('Nama File / Judul')).toHaveValue(file.name);

			await page.getByRole('button', { name: 'Simpan & Buka Detail' }).click();
			await expect(page).toHaveURL(/\/transcripts\/\d+$/);
			await expect(page.getByRole('heading', { name: file.name })).toBeVisible();
			await page.getByRole('button', { name: 'Tampilkan Teks Transkrip' }).click();
			await expect(page.locator('.whitespace-pre-wrap')).toContainText(
				file.content.split('\n').at(-1) ?? ''
			);
		}

		await gotoReady(page, '/');
		await expect(page.locator('tbody tr')).toHaveCount(2);
		await expect(page.locator('tbody tr', { hasText: 'notulen-sprint.txt' })).toHaveCount(1);
		await expect(page.locator('tbody tr', { hasText: 'catatan-rapat.md' })).toHaveCount(1);
	});

	test('empty/whitespace files and empty text are rejected without creating transcripts', async ({
		makeUser
	}) => {
		const user = await makeUser('dash-invalid');
		const { page, request } = user;

		await gotoReady(page, '/');
		await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
		const fileInput = page.getByLabel('Muat dari File Lokal');

		await fileInput.setInputFiles({
			name: 'kosong.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('', 'utf8')
		});
		await expect(page.getByRole('alert')).toContainText('File yang dipilih kosong');

		await fileInput.setInputFiles({
			name: 'spasi.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('   \n\t  \n', 'utf8')
		});
		await expect(page.getByRole('alert')).toContainText('File yang dipilih kosong');
		await expect(page.getByLabel('Isi Transkrip Rapat')).toHaveValue('');

		await page.getByRole('button', { name: 'Simpan & Buka Detail' }).click();
		await expect(page.getByRole('alert')).toContainText('Teks transkrip wajib diisi');
		await expect(page).toHaveURL(`${FRONTEND_ORIGIN}/`);

		// Backend validation remains authoritative
		const csrf = await getCsrfToken(request);
		const blank = await request.post('/api/transcripts', {
			headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf },
			data: { raw_text: '    ' }
		});
		expect(blank.status()).toBe(400);
		expect(((await blank.json()) as { error: string }).error).toContain('raw_text is required');

		const injected = await request.post('/api/transcripts', {
			headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf },
			data: { raw_text: 'valid text', user_id: user.id }
		});
		expect(injected.status()).toBe(400);

		expect(await countOwnTranscripts(request)).toBe(0);
	});

	test('rapid repeated submission creates exactly one transcript', async ({ makeUser }) => {
		const user = await makeUser('dash-dup');
		const { page, request } = user;
		let postCount = 0;

		page.on('request', (r) => {
			if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/transcripts') postCount += 1;
		});

		// Delay (not mock) the real backend response so the in-flight state is observable.
		await page.route('**/api/transcripts', async (route) => {
			if (route.request().method() === 'POST') {
				await new Promise((resolve) => setTimeout(resolve, 1500));
			}
			await route.continue();
		});

		await gotoReady(page, '/');
		await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
		await page.getByLabel('Nama File / Judul').fill('duplikat-e2e.txt');
		await page.getByLabel('Isi Transkrip Rapat').fill('Transkrip untuk uji pencegahan duplikasi.');

		const submit = page.getByRole('button', { name: 'Simpan & Buka Detail' });
		await submit.click();

		const busyButton = page.getByRole('button', { name: 'Menyimpan...' });
		await expect(busyButton).toBeDisabled();
		await busyButton.click({ force: true }).catch(() => undefined);
		await page.getByLabel('Nama File / Judul').press('Enter');

		await expect(page).toHaveURL(/\/transcripts\/\d+$/, { timeout: 15_000 });
		await page.unroute('**/api/transcripts');

		expect(postCount).toBe(1);
		expect(await countOwnTranscripts(request)).toBe(1);
	});

	test('pagination shows 20 newest transcripts per page', async ({ makeUser }) => {
		const user = await makeUser('dash-page');
		const { page, request } = user;

		for (let i = 1; i <= 21; i++) {
			const label = String(i).padStart(2, '0');
			await createTranscriptViaApi(
				request,
				`Transkrip paginasi nomor ${label}.`,
				`page-item-${label}.txt`
			);
		}

		await gotoReady(page, '/');
		await expect(page.locator('tbody tr')).toHaveCount(20);
		await expect(page.locator('tbody tr').first()).toContainText('page-item-21.txt');
		await expect(page.getByText(/^Halaman/)).toContainText('Halaman 1 dari 2');
		await expect(page.getByText(/^Halaman/)).toContainText('21 transkrip');
		await expect(page.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();

		await page.getByRole('button', { name: 'Berikutnya' }).click();
		await expect(page.locator('tbody tr')).toHaveCount(1);
		await expect(page.locator('tbody tr').first()).toContainText('page-item-01.txt');
		await expect(page.getByText(/^Halaman/)).toContainText('Halaman 2 dari 2');
		await expect(page.getByRole('button', { name: 'Berikutnya' })).toBeDisabled();

		await page.getByRole('button', { name: 'Sebelumnya' }).click();
		await expect(page.locator('tbody tr')).toHaveCount(20);
	});
});
