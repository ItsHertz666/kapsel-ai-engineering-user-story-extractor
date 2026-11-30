/**
 * Playwright E2E test-data fixture CLI (test infrastructure only).
 *
 * Safety guarantees:
 * - Every command aborts unless current_database() === 'kapsel_test'.
 * - Only operates on accounts whose email ends with '@e2e.kapsel.test'.
 * - Cleanup deletes ONLY the exact emails listed in the tracking files produced by the
 *   current Playwright run (no LIKE patterns, no broad DELETE statements).
 * - Never prints secret values (only booleans describing configuration presence).
 *
 * Output protocol: the final stdout line starts with '__E2E_JSON__' followed by JSON.
 */
import fs from 'node:fs';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db';
import { users, sessions, transcripts, userStories, acceptanceCriteria } from '../src/db/schema';
import { hashPassword } from '../src/utils/auth';
import { createSession } from '../src/services/auth';

const REQUIRED_DATABASE = 'kapsel_test';
const E2E_EMAIL_DOMAIN = '@e2e.kapsel.test';

function emit(data: unknown): void {
	console.log('__E2E_JSON__' + JSON.stringify(data));
}

function fail(message: string): never {
	emit({ error: message });
	process.exit(1);
}

async function assertTestDatabase(): Promise<string> {
	const rows = await db.execute(sql`SELECT current_database() AS db`);
	const name = (rows[0] as { db?: string } | undefined)?.db;
	if (name !== REQUIRED_DATABASE) {
		fail(`Refusing to run: connected database is not '${REQUIRED_DATABASE}'.`);
	}
	return name;
}

function assertE2eEmail(email: string | undefined): string {
	const normalized = (email ?? '').trim().toLowerCase();
	if (!normalized.endsWith(E2E_EMAIL_DOMAIN)) {
		fail(`Refusing to operate on non-E2E email address.`);
	}
	return normalized;
}

async function findE2eUserId(email: string): Promise<string> {
	const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
	if (!row) fail('E2E user not found.');
	return row.id;
}

async function assertTranscriptOwnedBy(email: string, transcriptId: number): Promise<void> {
	const userId = await findE2eUserId(email);
	const [row] = await db
		.select({ id: transcripts.id })
		.from(transcripts)
		.where(and(eq(transcripts.id, transcriptId), eq(transcripts.userId, userId)));
	if (!row) fail('Transcript is not owned by the given E2E user.');
}

async function loadStoryWithCriteria(storyId: number) {
	const [story] = await db.select().from(userStories).where(eq(userStories.id, storyId));
	if (!story) fail('User story not found.');
	const criteria = await db
		.select()
		.from(acceptanceCriteria)
		.where(eq(acceptanceCriteria.userStoryId, storyId))
		.orderBy(asc(acceptanceCriteria.sortOrder), asc(acceptanceCriteria.id));
	return { ...story, acceptanceCriteria: criteria };
}

async function main(): Promise<void> {
	const [command, ...args] = process.argv.slice(2);
	const database = await assertTestDatabase();

	switch (command) {
		case 'check': {
			emit({
				database,
				hasOpenRouterKey: Boolean(Bun.env.OPENROUTER_API_KEY?.trim()),
				hasOpenRouterModel: Boolean(Bun.env.OPENROUTER_MODEL?.trim()),
				hasCsrfMasterKey: Boolean(Bun.env.CSRF_MASTER_KEY?.trim())
			});
			return;
		}

		case 'create-user': {
			const email = assertE2eEmail(args[0]);
			const password = args[1];
			const role = args[2] === 'admin' ? 'admin' : 'user';
			if (!password || password.length < 8) fail('Password must be at least 8 characters.');

			const [created] = await db
				.insert(users)
				.values({ email, passwordHash: await hashPassword(password), role, isActive: true })
				.returning({ id: users.id, email: users.email, role: users.role });
			if (!created) fail('Failed to create E2E user.');

			const session = await createSession(created.id);
			emit({ id: created.id, email: created.email, role: created.role, sessionToken: session.rawToken });
			return;
		}

		case 'seed-story': {
			const email = assertE2eEmail(args[0]);
			const transcriptId = Number(args[1]);
			if (!Number.isInteger(transcriptId) || transcriptId <= 0) fail('Invalid transcript ID.');
			await assertTranscriptOwnedBy(email, transcriptId);

			const [story] = await db
				.insert(userStories)
				.values({
					transcriptId,
					role: 'Kepala HR',
					feature: 'melihat rekap kehadiran bulanan karyawan',
					benefit: 'menghitung gaji dengan akurat',
					status: 'draft'
				})
				.returning({ id: userStories.id });
			if (!story) fail('Failed to seed user story.');

			await db.insert(acceptanceCriteria).values([
				{ userStoryId: story.id, givenText: 'G1 kepala HR sudah login', whenText: 'W1 membuka menu rekap', thenText: 'T1 rekap bulanan tampil', sortOrder: 1 },
				{ userStoryId: story.id, givenText: 'G2 data kehadiran tersedia', whenText: 'W2 memilih bulan', thenText: 'T2 total jam kerja tampil', sortOrder: 2 }
			]);

			emit({ storyId: story.id });
			return;
		}

		case 'get-story': {
			const email = assertE2eEmail(args[0]);
			const storyId = Number(args[1]);
			if (!Number.isInteger(storyId) || storyId <= 0) fail('Invalid story ID.');
			const story = await loadStoryWithCriteria(storyId);
			await assertTranscriptOwnedBy(email, story.transcriptId);
			emit(story);
			return;
		}

		case 'list-stories': {
			const email = assertE2eEmail(args[0]);
			const transcriptId = Number(args[1]);
			if (!Number.isInteger(transcriptId) || transcriptId <= 0) fail('Invalid transcript ID.');
			await assertTranscriptOwnedBy(email, transcriptId);
			const stories = await db
				.select({ id: userStories.id })
				.from(userStories)
				.where(eq(userStories.transcriptId, transcriptId))
				.orderBy(asc(userStories.id));
			const result = [];
			for (const s of stories) {
				result.push(await loadStoryWithCriteria(s.id));
			}
			const [t] = await db
				.select({ status: transcripts.status })
				.from(transcripts)
				.where(eq(transcripts.id, transcriptId));
			emit({ transcriptStatus: t?.status ?? null, stories: result });
			return;
		}

		case 'cleanup': {
			const emails = new Set<string>();
			for (const file of args) {
				if (!fs.existsSync(file)) continue;
				for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
					const candidate = line.trim().toLowerCase();
					if (candidate.endsWith(E2E_EMAIL_DOMAIN)) emails.add(candidate);
				}
			}

			if (emails.size === 0) {
				emit({ deletedUsers: 0 });
				return;
			}

			const targets = await db
				.select({ id: users.id })
				.from(users)
				.where(inArray(users.email, Array.from(emails)));
			const ids = targets.map((t) => t.id);

			if (ids.length > 0) {
				await db.transaction(async (tx) => {
					// transcripts cascade to user_stories, acceptance_criteria, extraction_runs, extraction_attempts
					await tx.delete(transcripts).where(inArray(transcripts.userId, ids));
					await tx.delete(sessions).where(inArray(sessions.userId, ids));
					await tx.delete(users).where(inArray(users.id, ids));
				});
			}

			emit({ deletedUsers: ids.length, trackedEmails: emails.size });
			return;
		}

		default:
			fail(`Unknown command: ${command ?? '(none)'}`);
	}
}

main()
	.then(() => process.exit(0))
	.catch((err: unknown) => {
		fail(err instanceof Error ? err.message.slice(0, 300) : 'Unknown fixture error');
	});
