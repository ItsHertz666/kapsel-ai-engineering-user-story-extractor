import fs from 'node:fs';
import { runFixture } from './support/backend';

export default async function globalTeardown(): Promise<void> {
	const file = process.env.E2E_TRACK_FILE;
	if (!file || !fs.existsSync(file)) return;

	const result = runFixture<{ deletedUsers: number; trackedEmails?: number }>('cleanup', file);
	console.log(
		`[e2e] cleanup: removed ${result.deletedUsers} test-owned account(s) (tracked: ${result.trackedEmails ?? 0}).`
	);
	fs.rmSync(file, { force: true });
}
