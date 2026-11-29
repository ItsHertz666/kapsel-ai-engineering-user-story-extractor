import { test, expect, gotoReady, FRONTEND_ORIGIN, HEX64 } from './support/fixtures';
import { trackEmail, uniqueEmail } from './support/tracking';

const PASSWORD = 'E2eRegister123!';

test.describe('Authentication & session lifecycle', () => {
	test('guest visiting the dashboard is redirected to login', async ({ page }) => {
		await page.goto('/');
		await expect(page).toHaveURL(/\/login$/);
		await expect(page.getByRole('button', { name: 'Masuk' })).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Dashboard Transkrip' })).toHaveCount(0);
	});

	test('invalid credentials show an error and keep the user on login', async ({ page }) => {
		await gotoReady(page, '/login');
		await page.getByLabel('Email').fill(uniqueEmail('nobody'));
		await page.getByLabel('Password', { exact: true }).fill('WrongPassword123!');
		await page.getByRole('button', { name: 'Masuk' }).click();

		await expect(page.getByRole('alert')).toContainText('Invalid email or password');
		await expect(page).toHaveURL(/\/login$/);
	});

	test('register → login → reload persistence → CSRF on mutation → logout → protected routes', async ({
		page,
		browser
	}) => {
		const email = uniqueEmail('register');
		trackEmail(email);
		let transcriptId = 0;
		let csrfFromHeader = '';

		await test.step('register a new account via the UI', async () => {
			await gotoReady(page, '/register');
			await page.getByLabel('Email').fill(email);
			await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
			await page.getByLabel('Konfirmasi Password').fill(PASSWORD);
			await page.getByRole('button', { name: 'Daftar' }).click();

			await expect(page).toHaveURL(/\/login\?registered=true$/);
			await expect(page.getByRole('status')).toContainText('Akun berhasil didaftarkan');
		});

		await test.step('log in and retrieve a CSRF token', async () => {
			await page.waitForLoadState('networkidle');
			await page.getByLabel('Email').fill(email);
			await page.getByLabel('Password', { exact: true }).fill(PASSWORD);

			const csrfResponse = page.waitForResponse(
				(r) => r.url().endsWith('/api/csrf-token') && r.request().method() === 'GET'
			);
			await page.getByRole('button', { name: 'Masuk' }).click();

			expect((await csrfResponse).status()).toBe(200);
			await expect(page).toHaveURL(`${FRONTEND_ORIGIN}/`);
			await expect(page.getByRole('heading', { name: 'Dashboard Transkrip' })).toBeVisible();
			await expect(page.getByText('Belum ada transkrip')).toBeVisible();
			await expect(page.getByRole('banner')).toContainText(email);
		});

		await test.step('full reload keeps the session and re-fetches the CSRF token', async () => {
			const csrfAfterReload = page.waitForResponse(
				(r) => r.url().endsWith('/api/csrf-token') && r.request().method() === 'GET'
			);
			await page.reload();
			expect((await csrfAfterReload).status()).toBe(200);
			await expect(page).toHaveURL(`${FRONTEND_ORIGIN}/`);
			await expect(page.getByRole('heading', { name: 'Dashboard Transkrip' })).toBeVisible();
			await page.waitForLoadState('networkidle');
		});

		await test.step('authenticated mutation carries X-CSRF-Token', async () => {
			await page.getByRole('button', { name: '+ Tambah Transkrip' }).click();
			await page.getByLabel('Isi Transkrip Rapat').fill('Rapat singkat untuk verifikasi CSRF E2E.');

			const createRequest = page.waitForRequest(
				(r) => r.url().endsWith('/api/transcripts') && r.method() === 'POST'
			);
			await page.getByRole('button', { name: 'Simpan & Buka Detail' }).click();
			const req = await createRequest;
			csrfFromHeader = req.headers()['x-csrf-token'] ?? '';
			expect(csrfFromHeader).toMatch(HEX64);

			await expect(page).toHaveURL(/\/transcripts\/\d+$/);
			transcriptId = Number(page.url().split('/').pop());
			expect(transcriptId).toBeGreaterThan(0);
		});

		await test.step('CSRF token and session token are not persisted in web storage', async () => {
			const storage = await page.evaluate(() => ({
				local: JSON.stringify(window.localStorage),
				session: JSON.stringify(window.sessionStorage),
				cookie: document.cookie
			}));
			expect(storage.local).not.toContain(csrfFromHeader);
			expect(storage.session).not.toContain(csrfFromHeader);
			expect(storage.local).not.toContain('kapsel_session');
			expect(storage.session).not.toContain('kapsel_session');
			// HttpOnly cookie must not be readable from JavaScript
			expect(storage.cookie).not.toContain('kapsel_session');
		});

		const sessionCookie = (await page.context().cookies()).find((c) => c.name === 'kapsel_session');
		expect(sessionCookie).toBeDefined();

		await test.step('logout sends X-CSRF-Token and returns to login', async () => {
			const logoutRequest = page.waitForRequest(
				(r) => r.url().endsWith('/api/auth/logout') && r.method() === 'POST'
			);
			const logoutResponse = page.waitForResponse(
				(r) => r.url().endsWith('/api/auth/logout') && r.request().method() === 'POST'
			);
			await page.getByRole('button', { name: 'Logout' }).click();

			expect((await logoutRequest).headers()['x-csrf-token'] ?? '').toMatch(HEX64);
			expect((await logoutResponse).status()).toBe(200);
			await expect(page).toHaveURL(/\/login$/);
		});

		await test.step('protected routes reject the logged-out user', async () => {
			await page.goto('/');
			await expect(page).toHaveURL(/\/login$/);
			await page.goto(`/transcripts/${transcriptId}`);
			await expect(page).toHaveURL(/\/login$/);
		});

		await test.step('the old session cookie can no longer access protected resources', async () => {
			const replay = await browser.newContext({ baseURL: FRONTEND_ORIGIN });
			try {
				await replay.addCookies([sessionCookie!]);
				const me = await replay.request.get('/api/auth/me');
				expect(me.status()).toBe(401);

				const list = await replay.request.get('/api/transcripts');
				expect(list.status()).toBe(401);

				const replayPage = await replay.newPage();
				await replayPage.goto('/');
				await expect(replayPage).toHaveURL(/\/login$/);
			} finally {
				await replay.close();
			}
		});
	});
});
