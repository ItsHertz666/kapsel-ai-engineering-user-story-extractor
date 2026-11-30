import { defineConfig, devices } from '@playwright/test';

/**
 * Kapsel AI Engineering — Playwright browser E2E configuration.
 *
 * Projects:
 * - e2e      : default browser suite (no external AI calls, no OpenRouter cost)
 * - ai-live  : live OpenRouter extraction suite (opt-in, explicitly selected)
 *
 * Tests run serially with a single worker for deterministic, rate-limit-friendly execution.
 */
export default defineConfig({
	testDir: './e2e',
	fullyParallel: false,
	workers: 1,
	retries: 0,
	forbidOnly: !!process.env.CI,
	timeout: 60_000,
	expect: { timeout: 10_000 },
	outputDir: 'test-results',
	reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
	globalSetup: './e2e/global-setup.ts',
	globalTeardown: './e2e/global-teardown.ts',
	use: {
		baseURL: 'http://localhost:5173',
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
		video: 'off',
		actionTimeout: 15_000,
		navigationTimeout: 30_000
	},
	projects: [
		{
			name: 'e2e',
			testIgnore: /[\\/]ai[\\/]/,
			use: { ...devices['Desktop Chrome'] }
		},
		{
			name: 'ai-live',
			testMatch: /[\\/]ai[\\/].*\.spec\.ts$/,
			timeout: 300_000,
			use: { ...devices['Desktop Chrome'] }
		}
	],
	webServer: [
		{
			command: 'bun run src/index.ts',
			cwd: '../backend',
			url: 'http://localhost:3000/api/auth/me',
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			stdout: 'ignore',
			stderr: 'pipe'
		},
		{
			command: 'bun run dev',
			url: 'http://localhost:5173/login',
			reuseExistingServer: !process.env.CI,
			timeout: 120_000,
			stdout: 'ignore',
			stderr: 'pipe'
		}
	]
});
