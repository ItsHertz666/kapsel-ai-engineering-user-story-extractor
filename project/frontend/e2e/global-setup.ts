import fs from 'node:fs';
import path from 'node:path';
import { runFixture, TRACK_DIR, type FixtureEnvCheck } from './support/backend';

export default async function globalSetup(): Promise<void> {
	const env = runFixture<FixtureEnvCheck>('check');
	if (env.database !== 'kapsel_test') {
		throw new Error('E2E aborted: backend is not configured for kapsel_test.');
	}
	if (!env.hasCsrfMasterKey) {
		throw new Error('E2E aborted: CSRF_MASTER_KEY is not configured for the backend.');
	}

	fs.mkdirSync(TRACK_DIR, { recursive: true });

	// Remove accounts tracked by previously interrupted runs (exact tracked emails only).
	const leftovers = fs
		.readdirSync(TRACK_DIR)
		.filter((f) => f.endsWith('.txt'))
		.map((f) => path.join(TRACK_DIR, f));
	if (leftovers.length > 0) {
		runFixture('cleanup', ...leftovers);
		for (const file of leftovers) fs.rmSync(file, { force: true });
	}

	const runId = Date.now().toString(36);
	process.env.E2E_RUN_ID = runId;
	process.env.E2E_TRACK_FILE = path.join(TRACK_DIR, `run-${runId}.txt`);
	fs.writeFileSync(process.env.E2E_TRACK_FILE, '', 'utf8');
}
