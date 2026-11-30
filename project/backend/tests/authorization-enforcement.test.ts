import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db';
import {
	users,
	sessions,
	transcripts,
	userStories,
	acceptanceCriteria,
	extractionRuns,
	extractionAttempts
} from '../src/db/schema';
import { handleRequest } from '../src/index';
import { createSession } from '../src/services/auth';
import { buildSessionCookie, hashPassword } from '../src/utils/auth';
import {
	processTranscript,
	type ProcessTranscriptOptions,
	type ProcessTranscriptResult
} from '../src/services/extractor';

describe('Phase 6 — Backend Authorization & Resource Ownership Enforcement', () => {
	const createdUserIds: string[] = [];
	const createdTranscriptIds: number[] = [];

	let userAId: string;
	let userBId: string;
	let adminId: string;

	let userACookie: string;
	let userBCookie: string;
	let adminCookie: string;

	let userACsrf: string;
	let userBCsrf: string;
	let adminCsrf: string;

	const ALLOWED_ORIGIN = 'http://localhost:5173';

	let userATranscriptId: number;
	let userAStoryId: number;

	beforeAll(async () => {
		const passwordHash = await hashPassword('Phase6TestPass123!');

		const [uA] = await db
			.insert(users)
			.values({
				email: 'phase6-usera@kapsel.test',
				passwordHash,
				role: 'user',
				isActive: true
			})
			.returning({ id: users.id });
		userAId = uA.id;
		createdUserIds.push(userAId);

		const [uB] = await db
			.insert(users)
			.values({
				email: 'phase6-userb@kapsel.test',
				passwordHash,
				role: 'user',
				isActive: true
			})
			.returning({ id: users.id });
		userBId = uB.id;
		createdUserIds.push(userBId);

		const [adm] = await db
			.insert(users)
			.values({
				email: 'phase6-admin@kapsel.test',
				passwordHash,
				role: 'admin',
				isActive: true
			})
			.returning({ id: users.id });
		adminId = adm.id;
		createdUserIds.push(adminId);

		const sessA = await createSession(userAId);
		const sessB = await createSession(userBId);
		const sessAdm = await createSession(adminId);

		userACookie = buildSessionCookie(sessA.rawToken);
		userBCookie = buildSessionCookie(sessB.rawToken);
		adminCookie = buildSessionCookie(sessAdm.rawToken);

		userACsrf = sessA.rawCsrfToken;
		userBCsrf = sessB.rawCsrfToken;
		adminCsrf = sessAdm.rawCsrfToken;

		// Seed one transcript + story + AC + extraction run + attempt owned by User A
		const [tA] = await db
			.insert(transcripts)
			.values({
				userId: userAId,
				rawText: 'Confidential meeting transcript belonging strictly to User A.',
				originalFilename: 'user-a-secret.txt',
				status: 'completed'
			})
			.returning({ id: transcripts.id });
		userATranscriptId = tA.id;
		createdTranscriptIds.push(userATranscriptId);

		const [sA] = await db
			.insert(userStories)
			.values({
				transcriptId: userATranscriptId,
				role: 'Project Manager',
				feature: 'View confidential roadmap',
				benefit: 'Plan quarterly releases',
				status: 'draft'
			})
			.returning({ id: userStories.id });
		userAStoryId = sA.id;

		await db.insert(acceptanceCriteria).values([
			{
				userStoryId: userAStoryId,
				givenText: 'PM is logged in',
				whenText: 'PM opens roadmap',
				thenText: 'Confidential milestones are displayed',
				sortOrder: 1
			}
		]);

		const [runA] = await db
			.insert(extractionRuns)
			.values({
				transcriptId: userATranscriptId,
				runNumber: 1,
				status: 'completed',
				startedAt: new Date(),
				completedAt: new Date()
			})
			.returning({ id: extractionRuns.id });

		await db.insert(extractionAttempts).values({
			runId: runA.id,
			attemptNumber: 1,
			modelName: 'openai/gpt-oss-120b',
			isFallback: false,
			httpStatusCode: 200,
			promptTokens: 500,
			completionTokens: 250,
			totalTokens: 750,
			durationMs: 420,
			status: 'success',
			promptRatePerMillionUsd: 0.03,
			completionRatePerMillionUsd: 0.15,
			estimatedCostUsd: 0.000053
		});
	});

	afterAll(async () => {
		if (createdTranscriptIds.length > 0) {
			await db.delete(transcripts).where(inArray(transcripts.id, createdTranscriptIds));
		}
		if (createdUserIds.length > 0) {
			await db.delete(sessions).where(inArray(sessions.userId, createdUserIds));
			await db.delete(users).where(inArray(users.id, createdUserIds));
		}
	});

	function createSpyProcessor() {
		const calls: Array<{ transcriptId: number; options?: ProcessTranscriptOptions }> = [];
		const processor = async (
			transcriptId: number,
			options?: ProcessTranscriptOptions
		): Promise<ProcessTranscriptResult> => {
			calls.push({ transcriptId, options });
			return {
				id: transcriptId,
				run_id: 1,
				run_number: 1,
				status: 'completed',
				user_stories_count: 1,
				attempts_count: 1,
				total_prompt_tokens: 100,
				total_completion_tokens: 50,
				total_tokens: 150,
				estimated_cost_usd: 0.00001
			};
		};
		return { calls, processor };
	}

	describe('A. Authentication Enforcement (Unauthenticated Requests -> 401)', () => {
		it('should reject unauthenticated POST /api/transcripts with 401', async () => {
			const req = new Request('http://localhost:3000/api/transcripts', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ raw_text: 'Unauthenticated transcript' })
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(401);
		});

		it('should reject unauthenticated GET /api/transcripts/:id with 401', async () => {
			const req = new Request(`http://localhost:3000/api/transcripts/${userATranscriptId}`, {
				method: 'GET'
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(401);
		});

		it('should reject unauthenticated POST /api/transcripts/:id/process with 401 without triggering AI processing', async () => {
			const spy = createSpyProcessor();
			const req = new Request(
				`http://localhost:3000/api/transcripts/${userATranscriptId}/process`,
				{ method: 'POST' }
			);

			const res = await handleRequest(req, { transcriptProcessor: spy.processor });
			expect(res.status).toBe(401);
			expect(spy.calls.length).toBe(0);
		});

		it('should reject unauthenticated PATCH /api/user-stories/:id with 401 without mutating data', async () => {
			const req = new Request(`http://localhost:3000/api/user-stories/${userAStoryId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ role: 'Hijacked Role' })
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(401);

			const [story] = await db.select().from(userStories).where(eq(userStories.id, userAStoryId));
			expect(story.role).toBe('Project Manager');
		});

		it('should reject unauthenticated PATCH /api/user-stories/:id/status with 401 without mutating data', async () => {
			const req = new Request(`http://localhost:3000/api/user-stories/${userAStoryId}/status`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ status: 'approved' })
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(401);

			const [story] = await db.select().from(userStories).where(eq(userStories.id, userAStoryId));
			expect(story.status).toBe('draft');
		});

		it('should reject unauthenticated PUT /api/user-stories/:id/acceptance-criteria with 401 without mutating data', async () => {
			const req = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`,
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						acceptance_criteria: [{ given: 'G', when: 'W', then: 'T' }]
					})
				}
			);

			const res = await handleRequest(req);
			expect(res.status).toBe(401);

			const acs = await db
				.select()
				.from(acceptanceCriteria)
				.where(eq(acceptanceCriteria.userStoryId, userAStoryId));
			expect(acs.length).toBe(1);
			expect(acs[0].givenText).toBe('PM is logged in');
		});
	});

	describe('B. Authorized Owner Operations (User A)', () => {
		it('should allow User A to create a transcript and assign user_id from session', async () => {
			const req = new Request('http://localhost:3000/api/transcripts', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
				body: JSON.stringify({
					raw_text: 'User A newly created meeting transcript',
					original_filename: 'meeting-a2.txt'
				})
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(201);
			const data = (await res.json()) as any;
			expect(data.id).toBeDefined();
			createdTranscriptIds.push(data.id);

			const [dbRow] = await db.select().from(transcripts).where(eq(transcripts.id, data.id));
			expect(dbRow.userId).toBe(userAId);
		});

		it('should allow User A to read their own transcript including stories, AC, and extraction metadata', async () => {
			const req = new Request(`http://localhost:3000/api/transcripts/${userATranscriptId}`, {
				method: 'GET',
				headers: { Cookie: userACookie }
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(200);
			const data = (await res.json()) as any;
			expect(data.id).toBe(userATranscriptId);
			expect(data.userId).toBe(userAId);
			expect(data.userStories.length).toBe(1);
			expect(data.extractionRuns.length).toBe(1);
			expect(data.usage_summary.lifetime.total_tokens).toBe(750);
		});

		it('should allow User A to trigger processing on their own transcript with scoped ownerUserId', async () => {
			const spy = createSpyProcessor();
			const req = new Request(
				`http://localhost:3000/api/transcripts/${userATranscriptId}/process`,
				{
					method: 'POST',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf }
				}
			);

			const res = await handleRequest(req, { transcriptProcessor: spy.processor });
			expect(res.status).toBe(200);
			expect(spy.calls.length).toBe(1);
			expect(spy.calls[0].transcriptId).toBe(userATranscriptId);
			expect(spy.calls[0].options?.ownerUserId).toBe(userAId);
		});

		it('should allow User A to update their own User Story content and status', async () => {
			const editReq = new Request(`http://localhost:3000/api/user-stories/${userAStoryId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
				body: JSON.stringify({ role: 'Senior PM' })
			});
			const editRes = await handleRequest(editReq);
			expect(editRes.status).toBe(200);
			const editData = (await editRes.json()) as any;
			expect(editData.role).toBe('Senior PM');
			expect(editData.status).toBe('edited');

			const statusReq = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/status`,
				{
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
					body: JSON.stringify({ status: 'approved' })
				}
			);
			const statusRes = await handleRequest(statusReq);
			expect(statusRes.status).toBe(200);
			const statusData = (await statusRes.json()) as any;
			expect(statusData.status).toBe('approved');
		});

		it('should allow User A to replace Acceptance Criteria on their own User Story', async () => {
			const req = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`,
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
					body: JSON.stringify({
						acceptance_criteria: [
							{
								given: 'Senior PM is authenticated',
								when: 'Senior PM clicks roadmap',
								then: 'Updated milestones appear',
								sort_order: 1
							}
						]
					})
				}
			);

			const res = await handleRequest(req);
			expect(res.status).toBe(200);
			const data = (await res.json()) as any;
			expect(data.acceptance_criteria.length).toBe(1);
			expect(data.acceptance_criteria[0].givenText).toBe('Senior PM is authenticated');
		});
	});

	describe('C. Cross-User Isolation (User B Denied Access to User A Resources)', () => {
		it('should deny User B from reading User A transcript and extraction results with 404', async () => {
			const req = new Request(`http://localhost:3000/api/transcripts/${userATranscriptId}`, {
				method: 'GET',
				headers: { Cookie: userBCookie }
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(404);
			const data = (await res.json()) as any;
			expect(data.error).toBe('Transcript not found');
			expect(data.rawText).toBeUndefined();
			expect(data.extractionRuns).toBeUndefined();
			expect(data.usage_summary).toBeUndefined();
		});

		it('should deny User B from processing User A transcript with 404 and NOT trigger AI processing', async () => {
			const spy = createSpyProcessor();
			const req = new Request(
				`http://localhost:3000/api/transcripts/${userATranscriptId}/process`,
				{
					method: 'POST',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: userBCookie, 'X-CSRF-Token': userBCsrf }
				}
			);

			const res = await handleRequest(req, { transcriptProcessor: spy.processor });
			expect(res.status).toBe(404);
			expect(spy.calls.length).toBe(0);
		});

		it('should deny User B from updating User A User Story content with 404 without mutating DB', async () => {
			const req = new Request(`http://localhost:3000/api/user-stories/${userAStoryId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userBCookie, 'X-CSRF-Token': userBCsrf },
				body: JSON.stringify({ role: 'User B Intruder' })
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(404);

			const [story] = await db.select().from(userStories).where(eq(userStories.id, userAStoryId));
			expect(story.role).toBe('Senior PM');
		});

		it('should deny User B from updating User A User Story status with 404 without mutating DB', async () => {
			const req = new Request(`http://localhost:3000/api/user-stories/${userAStoryId}/status`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userBCookie, 'X-CSRF-Token': userBCsrf },
				body: JSON.stringify({ status: 'rejected' })
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(404);

			const [story] = await db.select().from(userStories).where(eq(userStories.id, userAStoryId));
			expect(story.status).toBe('approved');
		});

		it('should deny User B from replacing User A Acceptance Criteria with 404 without mutating DB', async () => {
			const req = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`,
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userBCookie, 'X-CSRF-Token': userBCsrf },
					body: JSON.stringify({
						acceptance_criteria: [{ given: 'Evil', when: 'Attack', then: 'Pwned' }]
					})
				}
			);

			const res = await handleRequest(req);
			expect(res.status).toBe(404);

			const acs = await db
				.select()
				.from(acceptanceCriteria)
				.where(eq(acceptanceCriteria.userStoryId, userAStoryId));
			expect(acs.length).toBe(1);
			expect(acs[0].givenText).toBe('Senior PM is authenticated');
		});

		it('should enforce ownerUserId at the processTranscript service layer (zero TOCTOU)', async () => {
			let caughtErr: any = null;
			try {
				await processTranscript(userATranscriptId, { ownerUserId: userBId });
			} catch (err) {
				caughtErr = err;
			}
			expect(caughtErr).not.toBeNull();
			expect(caughtErr.statusCode).toBe(404);

			// Confirm no extra extraction run was created
			const runs = await db
				.select()
				.from(extractionRuns)
				.where(eq(extractionRuns.transcriptId, userATranscriptId));
			expect(runs.length).toBe(1);
		});
	});

	describe('D. Payload Ownership Injection Prevention', () => {
		it('should reject user_id or userId injection on POST /api/transcripts with 400', async () => {
			const payloads = [
				{ raw_text: 'Injected 1', user_id: userAId },
				{ raw_text: 'Injected 2', userId: userAId },
				{ raw_text: 'Injected 3', owner_id: userAId }
			];

			for (const payload of payloads) {
				const req = new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userBCookie, 'X-CSRF-Token': userBCsrf },
					body: JSON.stringify(payload)
				});
				const res = await handleRequest(req);
				expect(res.status).toBe(400);
				const data = (await res.json()) as any;
				expect(data.error).toContain('Prohibited or unknown field');
			}
		});

		it('should reject ownership field injection on PATCH /api/user-stories/:id and /status with 400', async () => {
			const editReq = new Request(`http://localhost:3000/api/user-stories/${userAStoryId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
				body: JSON.stringify({ role: 'PM', transcript_id: 999 })
			});
			expect((await handleRequest(editReq)).status).toBe(400);

			const statusReq = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/status`,
				{
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
					body: JSON.stringify({ status: 'rejected', user_id: userBId })
				}
			);
			expect((await handleRequest(statusReq)).status).toBe(400);
		});

		it('should reject ownership field injection on PUT /api/user-stories/:id/acceptance-criteria with 400', async () => {
			const bodyInjectionReq = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`,
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
					body: JSON.stringify({
						user_id: userBId,
						acceptance_criteria: [{ given: 'G', when: 'W', then: 'T' }]
					})
				}
			);
			expect((await handleRequest(bodyInjectionReq)).status).toBe(400);

			const itemInjectionReq = new Request(
				`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`,
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie, 'X-CSRF-Token': userACsrf },
					body: JSON.stringify({
						acceptance_criteria: [
							{ given: 'G', when: 'W', then: 'T', user_story_id: 9999 }
						]
					})
				}
			);
			expect((await handleRequest(itemInjectionReq)).status).toBe(400);
		});
	});

	describe('E. Admin Authorization Boundary (No Ownership Bypass)', () => {
		it('should deny Admin from reading User A transcript with 404', async () => {
			const req = new Request(`http://localhost:3000/api/transcripts/${userATranscriptId}`, {
				method: 'GET',
				headers: { Cookie: adminCookie }
			});

			const res = await handleRequest(req);
			expect(res.status).toBe(404);
		});

		it('should deny Admin from processing User A transcript with 404 without triggering AI processing', async () => {
			const spy = createSpyProcessor();
			const req = new Request(
				`http://localhost:3000/api/transcripts/${userATranscriptId}/process`,
				{
					method: 'POST',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: adminCookie, 'X-CSRF-Token': adminCsrf }
				}
			);

			const res = await handleRequest(req, { transcriptProcessor: spy.processor });
			expect(res.status).toBe(404);
			expect(spy.calls.length).toBe(0);
		});

		it('should deny Admin from mutating User A User Story or Acceptance Criteria with 404', async () => {
			const editRes = await handleRequest(
				new Request(`http://localhost:3000/api/user-stories/${userAStoryId}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
					body: JSON.stringify({ role: 'Admin Override' })
				})
			);
			expect(editRes.status).toBe(404);

			const statusRes = await handleRequest(
				new Request(`http://localhost:3000/api/user-stories/${userAStoryId}/status`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
					body: JSON.stringify({ status: 'rejected' })
				})
			);
			expect(statusRes.status).toBe(404);

			const acRes = await handleRequest(
				new Request(`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`, {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
					body: JSON.stringify({
						acceptance_criteria: [{ given: 'Admin', when: 'Override', then: 'Fail' }]
					})
				})
			);
			expect(acRes.status).toBe(404);

			// Confirm User A's data remains untouched
			const [story] = await db.select().from(userStories).where(eq(userStories.id, userAStoryId));
			expect(story.role).toBe('Senior PM');
			expect(story.status).toBe('approved');
		});

		it('should allow Admin to create and read their own transcript normally', async () => {
			const createRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: adminCookie, 'X-CSRF-Token': adminCsrf },
					body: JSON.stringify({ raw_text: 'Admin own transcript' })
				})
			);
			expect(createRes.status).toBe(201);
			const created = (await createRes.json()) as any;
			createdTranscriptIds.push(created.id);

			const getRes = await handleRequest(
				new Request(`http://localhost:3000/api/transcripts/${created.id}`, {
					method: 'GET',
					headers: { Cookie: adminCookie }
				})
			);
			expect(getRes.status).toBe(200);
			const fetched = (await getRes.json()) as any;
			expect(fetched.userId).toBe(adminId);
		});
	});
});
