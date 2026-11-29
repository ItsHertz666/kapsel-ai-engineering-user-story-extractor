import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const BACKEND_DIR = path.resolve(here, '../../../backend');
export const TRACK_DIR = path.resolve(here, '../.tmp');

const JSON_PREFIX = '__E2E_JSON__';

/**
 * Run the backend E2E fixture CLI (project/backend/scripts/e2e-fixtures.ts).
 * The CLI refuses to run unless connected to `kapsel_test` and never prints secrets.
 */
export function runFixture<T>(...args: string[]): T {
	const result = spawnSync('bun', ['run', 'scripts/e2e-fixtures.ts', ...args], {
		cwd: BACKEND_DIR,
		encoding: 'utf8',
		timeout: 90_000
	});

	const stdout = result.stdout ?? '';
	const line = stdout
		.split(/\r?\n/)
		.reverse()
		.find((l) => l.startsWith(JSON_PREFIX));

	if (!line) {
		throw new Error(
			`E2E fixture "${args[0]}" produced no JSON output (exit ${result.status}). ${(result.stderr ?? '').slice(0, 300)}`
		);
	}

	const data = JSON.parse(line.slice(JSON_PREFIX.length)) as T & { error?: string };
	if (result.status !== 0 || data.error) {
		throw new Error(`E2E fixture "${args[0]}" failed: ${data.error ?? `exit ${result.status}`}`);
	}
	return data;
}

export interface FixtureEnvCheck {
	database: string;
	hasOpenRouterKey: boolean;
	hasOpenRouterModel: boolean;
	hasCsrfMasterKey: boolean;
}

export interface FixtureUser {
	id: string;
	email: string;
	role: 'user' | 'admin';
	sessionToken: string;
}

export interface FixtureCriterion {
	id: number;
	givenText: string;
	whenText: string;
	thenText: string;
	sortOrder: number | null;
}

export interface FixtureStory {
	id: number;
	transcriptId: number;
	role: string;
	feature: string;
	benefit: string;
	status: string | null;
	acceptanceCriteria: FixtureCriterion[];
}
