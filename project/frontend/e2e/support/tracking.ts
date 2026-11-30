import fs from 'node:fs';

let counter = 0;

function trackFile(): string {
	const file = process.env.E2E_TRACK_FILE;
	if (!file) {
		throw new Error('E2E_TRACK_FILE is not set. Run tests through the Playwright config.');
	}
	return file;
}

/**
 * Generate a unique, run-scoped E2E email address in the reserved test domain.
 */
export function uniqueEmail(label: string): string {
	counter += 1;
	const runId = process.env.E2E_RUN_ID ?? 'local';
	const salt = Math.random().toString(36).slice(2, 7);
	const safeLabel = label.toLowerCase().replace(/[^a-z0-9-]/g, '');
	return `e2e-${runId}-${safeLabel}-${counter}-${salt}@e2e.kapsel.test`;
}

/**
 * Record an email created by this run so global teardown can remove exactly these accounts.
 * Must be called BEFORE the account is created to guarantee cleanup on mid-test failure.
 */
export function trackEmail(email: string): void {
	fs.appendFileSync(trackFile(), `${email}\n`, 'utf8');
}
