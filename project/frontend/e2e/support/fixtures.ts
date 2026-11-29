import {
	test as base,
	expect,
	type APIRequestContext,
	type Browser,
	type BrowserContext,
	type Page
} from '@playwright/test';
import { runFixture, type FixtureStory, type FixtureUser } from './backend';
import { trackEmail, uniqueEmail } from './tracking';

export const FRONTEND_ORIGIN = 'http://localhost:5173';
export const TEST_PASSWORD = 'E2ePlaywright123!';
const HEX64 = /^[0-9a-f]{64}$/;

export interface TestUser {
	id: string;
	email: string;
	password: string;
	role: 'user' | 'admin';
	context: BrowserContext;
	page: Page;
	request: APIRequestContext;
}

async function createAuthenticatedUser(
	browser: Browser,
	label: string,
	role: 'user' | 'admin'
): Promise<TestUser> {
	const email = uniqueEmail(label);
	trackEmail(email);
	const created = runFixture<FixtureUser>('create-user', email, TEST_PASSWORD, role);

	const context = await browser.newContext({ baseURL: FRONTEND_ORIGIN });
	await context.addCookies([
		{
			name: 'kapsel_session',
			value: created.sessionToken,
			domain: 'localhost',
			path: '/',
			httpOnly: true,
			secure: false,
			sameSite: 'Lax'
		}
	]);
	const page = await context.newPage();

	return {
		id: created.id,
		email: created.email,
		password: TEST_PASSWORD,
		role: created.role,
		context,
		page,
		request: context.request
	};
}

interface KapselFixtures {
	/** Create an isolated, authenticated user with its own browser context. */
	makeUser: (label: string, role?: 'user' | 'admin') => Promise<TestUser>;
}

export const test = base.extend<KapselFixtures>({
	makeUser: async ({ browser }, use) => {
		const contexts: BrowserContext[] = [];
		await use(async (label, role = 'user') => {
			const user = await createAuthenticatedUser(browser, label, role);
			contexts.push(user.context);
			return user;
		});
		for (const ctx of contexts) {
			await ctx.close();
		}
	}
});

export { expect };

/** Navigate and wait until the SvelteKit app has hydrated and initial requests settled. */
export async function gotoReady(page: Page, url: string): Promise<void> {
	await page.goto(url);
	await page.waitForLoadState('networkidle');
}

/** Retrieve the session-bound CSRF token through the Vite proxy. */
export async function getCsrfToken(request: APIRequestContext): Promise<string> {
	const res = await request.get('/api/csrf-token');
	expect(res.status()).toBe(200);
	const body = (await res.json()) as { csrf_token: string };
	expect(body.csrf_token).toMatch(HEX64);
	return body.csrf_token;
}

/** Create a transcript through the authenticated, CSRF-protected API. */
export async function createTranscriptViaApi(
	request: APIRequestContext,
	rawText: string,
	originalFilename: string | null = null
): Promise<number> {
	const csrf = await getCsrfToken(request);
	const res = await request.post('/api/transcripts', {
		headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf },
		data: { raw_text: rawText, original_filename: originalFilename }
	});
	expect(res.status()).toBe(201);
	const body = (await res.json()) as { id: number };
	return body.id;
}

export async function countOwnTranscripts(request: APIRequestContext): Promise<number> {
	const res = await request.get('/api/transcripts?page=1&limit=100');
	expect(res.status()).toBe(200);
	const body = (await res.json()) as { pagination: { total: number } };
	return body.pagination.total;
}

export function seedStory(user: TestUser, transcriptId: number): number {
	return runFixture<{ storyId: number }>('seed-story', user.email, String(transcriptId)).storyId;
}

export function getPersistedStory(user: TestUser, storyId: number): FixtureStory {
	return runFixture<FixtureStory>('get-story', user.email, String(storyId));
}

export { HEX64 };
