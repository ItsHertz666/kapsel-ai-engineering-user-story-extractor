import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db';
import {
	users,
	sessions,
	transcripts,
	userStories,
	acceptanceCriteria,
	extractionRuns
} from '../src/db/schema';
import { handleRequest } from '../src/index';
import { createSession, rotateSession, type SessionContext } from '../src/services/auth';
import { requireCsrf } from '../src/middleware/auth';
import { buildSessionCookie, hashPassword } from '../src/utils/auth';
import { normalizeOrigin, isOriginAllowed, buildCorsHeaders } from '../src/utils/security';
import type { ProcessTranscriptResult } from '../src/services/extractor';

describe('Phase 7 — Backend Integration Readiness (CSRF, Dynamic CORS, Transcript Listing)', () => {
	const ALLOWED_ORIGIN = 'http://localhost:5173';
	const DISALLOWED_ORIGIN = 'http://evil.example.com';

	const createdUserIds: string[] = [];
	const createdTranscriptIds: number[] = [];

	let userAId: string;
	let userBId: string;
	let userEmptyId: string;
	let adminId: string;

	let userACookie: string;
	let userBCookie: string;
	let userEmptyCookie: string;
	let adminCookie: string;

	let userACsrf: string;
	let userBCsrf: string;
	let adminCsrf: string;

	let userASessionId: string;
	let userATranscriptIds: number[] = [];
	let userBTranscriptId: number;
	let adminTranscriptId: number;
	let userAStoryId: number;

	beforeAll(async () => {
		const passwordHash = await hashPassword('Phase7SecurePass123!');

		const [uA] = await db
			.insert(users)
			.values({
				email: 'phase7-usera@kapsel.test',
				passwordHash,
				role: 'user',
				isActive: true
			})
			.returning({ id: users.id });
		userAId = uA!.id;
		createdUserIds.push(userAId);

		const [uB] = await db
			.insert(users)
			.values({
				email: 'phase7-userb@kapsel.test',
				passwordHash,
				role: 'user',
				isActive: true
			})
			.returning({ id: users.id });
		userBId = uB!.id;
		createdUserIds.push(userBId);

		const [uEmpty] = await db
			.insert(users)
			.values({
				email: 'phase7-empty@kapsel.test',
				passwordHash,
				role: 'user',
				isActive: true
			})
			.returning({ id: users.id });
		userEmptyId = uEmpty!.id;
		createdUserIds.push(userEmptyId);

		const [adm] = await db
			.insert(users)
			.values({
				email: 'phase7-admin@kapsel.test',
				passwordHash,
				role: 'admin',
				isActive: true
			})
			.returning({ id: users.id });
		adminId = adm!.id;
		createdUserIds.push(adminId);

		const sessA = await createSession(userAId);
		const sessB = await createSession(userBId);
		const sessEmpty = await createSession(userEmptyId);
		const sessAdm = await createSession(adminId);

		userASessionId = sessA.sessionId;
		userACookie = buildSessionCookie(sessA.rawToken);
		userBCookie = buildSessionCookie(sessB.rawToken);
		userEmptyCookie = buildSessionCookie(sessEmpty.rawToken);
		adminCookie = buildSessionCookie(sessAdm.rawToken);

		userACsrf = sessA.rawCsrfToken;
		userBCsrf = sessB.rawCsrfToken;
		adminCsrf = sessAdm.rawCsrfToken;

		// Seed 3 transcripts for User A with deterministic distinct timestamps
		const baseTime = new Date('2026-11-20T10:00:00.000Z').getTime();
		for (let i = 1; i <= 3; i++) {
			const ts = new Date(baseTime + i * 60_000);
			const [t] = await db
				.insert(transcripts)
				.values({
					userId: userAId,
					rawText: `Secret raw content for User A transcript #${i}`,
					originalFilename: `userA-meeting-${i}.txt`,
					status: i === 3 ? 'completed' : 'queued',
					errorMessage: i === 2 ? 'Internal provider timeout detail' : null,
					createdAt: ts,
					updatedAt: ts
				})
				.returning({ id: transcripts.id });
			userATranscriptIds.push(t!.id);
			createdTranscriptIds.push(t!.id);
		}

		// Attach a user story + AC to User A's newest transcript
		const [sA] = await db
			.insert(userStories)
			.values({
				transcriptId: userATranscriptIds[2]!,
				role: 'Engineer',
				feature: 'Review meeting stories',
				benefit: 'Ship faster',
				status: 'draft'
			})
			.returning({ id: userStories.id });
		userAStoryId = sA!.id;

		await db.insert(acceptanceCriteria).values({
			userStoryId: userAStoryId,
			givenText: 'User is signed in',
			whenText: 'User opens story',
			thenText: 'Story details appear',
			sortOrder: 1
		});

		// Seed 1 transcript for User B (with an extraction run)
		const [tB] = await db
			.insert(transcripts)
			.values({
				userId: userBId,
				rawText: 'Secret raw content for User B',
				originalFilename: 'userB-meeting.txt',
				status: 'completed'
			})
			.returning({ id: transcripts.id });
		userBTranscriptId = tB!.id;
		createdTranscriptIds.push(userBTranscriptId);

		await db.insert(extractionRuns).values({
			transcriptId: userBTranscriptId,
			runNumber: 1,
			status: 'completed',
			startedAt: new Date(),
			completedAt: new Date()
		});

		// Seed 1 transcript for Admin
		const [tAdm] = await db
			.insert(transcripts)
			.values({
				userId: adminId,
				rawText: 'Secret raw content for Admin',
				originalFilename: 'admin-meeting.txt',
				status: 'queued'
			})
			.returning({ id: transcripts.id });
		adminTranscriptId = tAdm!.id;
		createdTranscriptIds.push(adminTranscriptId);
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

	// ────────────────────────────────────────────────────────────────────────
	// A. CSRF Protection
	// ────────────────────────────────────────────────────────────────────────
	describe('A. CSRF Protection', () => {
		it('should allow authenticated GET requests without CSRF token', async () => {
			const resMe = await handleRequest(
				new Request('http://localhost:3000/api/auth/me', {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(resMe.status).toBe(200);

			const resList = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(resList.status).toBe(200);

			const resDetail = await handleRequest(
				new Request(`http://localhost:3000/api/transcripts/${userATranscriptIds[0]}`, {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(resDetail.status).toBe(200);
		});

		it('should return a stable session-bound token on repeated GET /api/csrf-token calls and never expose session token', async () => {
			const res1 = await handleRequest(
				new Request('http://localhost:3000/api/csrf-token', {
					method: 'GET',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: userACookie }
				})
			);
			expect(res1.status).toBe(200);
			expect(res1.headers.get('cache-control')).toBe('private, no-store');
			const data1 = (await res1.json()) as any;
			expect(data1.csrf_token).toBe(userACsrf);
			expect(data1.sessionToken).toBeUndefined();
			expect(data1.sessionTokenHash).toBeUndefined();

			const res2 = await handleRequest(
				new Request('http://localhost:3000/api/csrf-token', {
					method: 'GET',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: userACookie }
				})
			);
			expect(res2.status).toBe(200);
			const data2 = (await res2.json()) as any;
			expect(data2.csrf_token).toBe(data1.csrf_token);
		});

		it('should reject authenticated POST, PATCH, PUT without X-CSRF-Token with 403 and zero DB mutation / AI calls', async () => {
			// POST /api/transcripts
			const postRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie },
					body: JSON.stringify({ raw_text: 'Should not be created' })
				})
			);
			expect(postRes.status).toBe(403);

			// POST /api/transcripts/:id/process
			let aiCalls = 0;
			const procRes = await handleRequest(
				new Request(`http://localhost:3000/api/transcripts/${userATranscriptIds[0]}/process`, {
					method: 'POST',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: userACookie }
				}),
				{
					transcriptProcessor: async (): Promise<ProcessTranscriptResult> => {
						aiCalls++;
						throw new Error('Must not be called');
					}
				}
			);
			expect(procRes.status).toBe(403);
			expect(aiCalls).toBe(0);

			// PATCH /api/user-stories/:id
			const patchRes = await handleRequest(
				new Request(`http://localhost:3000/api/user-stories/${userAStoryId}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie },
					body: JSON.stringify({ role: 'Unchanged Role' })
				})
			);
			expect(patchRes.status).toBe(403);

			// PUT /api/user-stories/:id/acceptance-criteria
			const putRes = await handleRequest(
				new Request(`http://localhost:3000/api/user-stories/${userAStoryId}/acceptance-criteria`, {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, Cookie: userACookie },
					body: JSON.stringify({
						acceptance_criteria: [{ given: 'X', when: 'Y', then: 'Z' }]
					})
				})
			);
			expect(putRes.status).toBe(403);

			// Verify zero DB mutations occurred
			const [story] = await db.select().from(userStories).where(eq(userStories.id, userAStoryId));
			expect(story!.role).toBe('Engineer');
			const acs = await db
				.select()
				.from(acceptanceCriteria)
				.where(eq(acceptanceCriteria.userStoryId, userAStoryId));
			expect(acs.length).toBe(1);
			expect(acs[0]!.givenText).toBe('User is signed in');
		});

		it('should permit mutation with a valid X-CSRF-Token and reject invalid or cross-user CSRF tokens', async () => {
			// Valid CSRF token
			const okRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: ALLOWED_ORIGIN,
						Cookie: userACookie,
						'X-CSRF-Token': userACsrf
					},
					body: JSON.stringify({ raw_text: 'Created with valid CSRF' })
				})
			);
			expect(okRes.status).toBe(201);
			const created = (await okRes.json()) as any;
			createdTranscriptIds.push(created.id);

			// Invalid CSRF token
			const badRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: ALLOWED_ORIGIN,
						Cookie: userACookie,
						'X-CSRF-Token': '0'.repeat(64)
					},
					body: JSON.stringify({ raw_text: 'Invalid CSRF' })
				})
			);
			expect(badRes.status).toBe(403);

			// Cross-user CSRF token (User A's token used with User B's session)
			const crossRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: ALLOWED_ORIGIN,
						Cookie: userBCookie,
						'X-CSRF-Token': userACsrf
					},
					body: JSON.stringify({ raw_text: 'Cross-user CSRF' })
				})
			);
			expect(crossRes.status).toBe(403);
		});

		it('should fail closed when stored CSRF hash is missing/empty or NULL, and enforce DB NOT NULL constraint', async () => {
			const dummyReq = new Request('http://localhost:3000/api/transcripts', {
				method: 'POST',
				headers: { 'X-CSRF-Token': userACsrf }
			});

			const nullHashContext: SessionContext = {
				sessionId: userASessionId,
				sessionTokenHash: 'a'.repeat(64),
				csrfTokenHash: null,
				user: {
					id: userAId,
					email: 'phase7-usera@kapsel.test',
					role: 'user',
					isActive: true,
					createdAt: new Date(),
					updatedAt: new Date()
				}
			};
			const resNull = requireCsrf(dummyReq, nullHashContext);
			expect(resNull.success).toBe(false);
			if (!resNull.success) expect(resNull.status).toBe(403);

			const emptyHashContext: SessionContext = { ...nullHashContext, csrfTokenHash: '' };
			const resEmpty = requireCsrf(dummyReq, emptyHashContext);
			expect(resEmpty.success).toBe(false);
			if (!resEmpty.success) expect(resEmpty.status).toBe(403);

			// Verify PostgreSQL NOT NULL constraint on sessions.csrf_token_hash
			const colRows = await db.execute(
				sql.raw(
					"SELECT is_nullable FROM information_schema.columns WHERE table_name = 'sessions' AND column_name = 'csrf_token_hash'"
				)
			);
			expect((colRows[0] as any)?.is_nullable).toBe('NO');
		});

		it('should invalidate old CSRF token immediately after session rotation and accept new CSRF token', async () => {
			const freshSession = await createSession(userBId);
			const oldCsrf = freshSession.rawCsrfToken;

			const rotated = await rotateSession(freshSession.sessionId);
			expect(rotated).not.toBeNull();
			const newCookie = buildSessionCookie(rotated!.rawToken);
			const newCsrf = rotated!.rawCsrfToken;
			expect(newCsrf).not.toBe(oldCsrf);

			// Old CSRF token fails against rotated session
			const oldTokenRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: ALLOWED_ORIGIN,
						Cookie: newCookie,
						'X-CSRF-Token': oldCsrf
					},
					body: JSON.stringify({ raw_text: 'Old token after rotation' })
				})
			);
			expect(oldTokenRes.status).toBe(403);

			// New CSRF token succeeds
			const newTokenRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: ALLOWED_ORIGIN,
						Cookie: newCookie,
						'X-CSRF-Token': newCsrf
					},
					body: JSON.stringify({ raw_text: 'New token after rotation' })
				})
			);
			expect(newTokenRes.status).toBe(201);
			const created = (await newTokenRes.json()) as any;
			createdTranscriptIds.push(created.id);
		});

		it('should fail authentication (401) for an invalid session before checking CSRF', async () => {
			const res = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: ALLOWED_ORIGIN,
						Cookie: buildSessionCookie('f'.repeat(64)),
						'X-CSRF-Token': userACsrf
					},
					body: JSON.stringify({ raw_text: 'Invalid session' })
				})
			);
			expect(res.status).toBe(401);
		});
	});

	// ────────────────────────────────────────────────────────────────────────
	// B. Dynamic CORS & Origin Validation
	// ────────────────────────────────────────────────────────────────────────
	describe('B. Dynamic CORS & Exact Origin Validation', () => {
		it('should return exact Access-Control-Allow-Origin, Credentials=true, and Vary=Origin for allowed origins', async () => {
			const res = await handleRequest(
				new Request('http://localhost:3000/api/auth/me', {
					method: 'GET',
					headers: { Origin: ALLOWED_ORIGIN, Cookie: userACookie }
				})
			);
			expect(res.status).toBe(200);
			expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
			expect(res.headers.get('access-control-allow-credentials')).toBe('true');
			expect(res.headers.get('vary')).toBe('Origin');
		});

		it('should NOT reflect disallowed origins and NEVER emit wildcard with credentials', async () => {
			const res = await handleRequest(
				new Request('http://localhost:3000/api/auth/me', {
					method: 'GET',
					headers: { Origin: DISALLOWED_ORIGIN, Cookie: userACookie }
				})
			);
			expect(res.headers.get('access-control-allow-origin')).toBeNull();
			expect(res.headers.get('access-control-allow-credentials')).toBeNull();
			expect(res.headers.get('vary')).toBe('Origin');

			// Also verify helper never returns wildcard
			const noOriginHeaders = buildCorsHeaders(null);
			expect(noOriginHeaders['Access-Control-Allow-Origin']).toBeUndefined();
			expect(noOriginHeaders['Access-Control-Allow-Credentials']).toBeUndefined();
			expect(noOriginHeaders['Vary']).toBe('Origin');
		});

		it('should handle OPTIONS preflight correctly for allowed vs disallowed origins', async () => {
			const okPreflight = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'OPTIONS',
					headers: { Origin: ALLOWED_ORIGIN }
				})
			);
			expect(okPreflight.status).toBe(204);
			expect(okPreflight.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
			expect(okPreflight.headers.get('access-control-allow-credentials')).toBe('true');
			expect(okPreflight.headers.get('vary')).toBe('Origin');

			const badPreflight = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'OPTIONS',
					headers: { Origin: DISALLOWED_ORIGIN }
				})
			);
			expect(badPreflight.status).toBe(403);
			expect(badPreflight.headers.get('access-control-allow-origin')).toBeNull();
			expect(badPreflight.headers.get('access-control-allow-credentials')).toBeNull();
		});

		it('should reject credentialed browser mutations from disallowed or missing origins without Fetch Metadata bypass', async () => {
			const badOriginRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Origin: DISALLOWED_ORIGIN,
						'Sec-Fetch-Site': 'same-origin',
						Cookie: userACookie,
						'X-CSRF-Token': userACsrf
					},
					body: JSON.stringify({ raw_text: 'Disallowed origin mutation' })
				})
			);
			expect(badOriginRes.status).toBe(403);

			const missingOriginRes = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'Sec-Fetch-Site': 'same-origin',
						Cookie: userACookie,
						'X-CSRF-Token': userACsrf
					},
					body: JSON.stringify({ raw_text: 'Missing origin mutation' })
				})
			);
			expect(missingOriginRes.status).toBe(403);
		});

		it('should prevent substring, suffix, prefix, path, and wildcard origin attacks', () => {
			expect(isOriginAllowed('http://localhost:5173')).toBe(true);
			expect(isOriginAllowed('http://localhost:5173.evil.com')).toBe(false);
			expect(isOriginAllowed('http://evil-localhost:5173')).toBe(false);
			expect(isOriginAllowed('http://localhost:5173/path')).toBe(false);
			expect(isOriginAllowed('http://localhost:5173/')).toBe(false);
			expect(isOriginAllowed('http://user:pass@localhost:5173')).toBe(false);
			expect(isOriginAllowed('*')).toBe(false);
			expect(normalizeOrigin('null')).toBeNull();
		});
	});

	// ────────────────────────────────────────────────────────────────────────
	// C. Paginated, Ownership-Scoped Transcript Listing (GET /api/transcripts)
	// ────────────────────────────────────────────────────────────────────────
	describe('C. Transcript Listing Endpoint (GET /api/transcripts)', () => {
		it('should reject unauthenticated GET /api/transcripts with 401', async () => {
			const res = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', { method: 'GET' })
			);
			expect(res.status).toBe(401);
		});

		it('should isolate transcript listings strictly per user (User A, User B, Admin)', async () => {
			// User A sees only User A's transcripts
			const resA = await handleRequest(
				new Request('http://localhost:3000/api/transcripts?page=1&limit=20', {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(resA.status).toBe(200);
			const dataA = (await resA.json()) as any;
			const idsA = dataA.items.map((x: any) => x.id);
			expect(idsA).not.toContain(userBTranscriptId);
			expect(idsA).not.toContain(adminTranscriptId);
			for (const id of userATranscriptIds) {
				expect(idsA).toContain(id);
			}

			// User B sees only User B's transcripts
			const resB = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'GET',
					headers: { Cookie: userBCookie }
				})
			);
			expect(resB.status).toBe(200);
			const dataB = (await resB.json()) as any;
			const idsB = dataB.items.map((x: any) => x.id);
			expect(idsB).toContain(userBTranscriptId);
			expect(idsB).not.toContain(userATranscriptIds[0]);
			expect(idsB).not.toContain(adminTranscriptId);

			// Admin sees ONLY Admin's own transcript (no bypass)
			const resAdm = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'GET',
					headers: { Cookie: adminCookie }
				})
			);
			expect(resAdm.status).toBe(200);
			const dataAdm = (await resAdm.json()) as any;
			expect(dataAdm.items.length).toBe(1);
			expect(dataAdm.items[0].id).toBe(adminTranscriptId);
		});

		it('should support deterministic newest-first ordering and pagination metadata', async () => {
			const resPage1 = await handleRequest(
				new Request('http://localhost:3000/api/transcripts?page=1&limit=2', {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(resPage1.status).toBe(200);
			const p1 = (await resPage1.json()) as any;
			expect(p1.pagination.page).toBe(1);
			expect(p1.pagination.limit).toBe(2);
			expect(p1.pagination.total).toBeGreaterThanOrEqual(3);
			expect(p1.pagination.totalPages).toBe(Math.ceil(p1.pagination.total / 2));
			expect(p1.items.length).toBe(2);

			// Newest-first check: created_at of item[0] >= item[1]
			const t0 = new Date(p1.items[0].created_at).getTime();
			const t1 = new Date(p1.items[1].created_at).getTime();
			expect(t0).toBeGreaterThanOrEqual(t1);

			// Page 2 returns remaining items with no overlap
			const resPage2 = await handleRequest(
				new Request('http://localhost:3000/api/transcripts?page=2&limit=2', {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(resPage2.status).toBe(200);
			const p2 = (await resPage2.json()) as any;
			expect(p2.pagination.page).toBe(2);
			const p1Ids = new Set(p1.items.map((x: any) => x.id));
			for (const item of p2.items) {
				expect(p1Ids.has(item.id)).toBe(false);
			}
		});

		it('should return valid empty pagination result for users with zero transcripts', async () => {
			const res = await handleRequest(
				new Request('http://localhost:3000/api/transcripts', {
					method: 'GET',
					headers: { Cookie: userEmptyCookie }
				})
			);
			expect(res.status).toBe(200);
			const data = (await res.json()) as any;
			expect(data.items).toEqual([]);
			expect(data.pagination).toEqual({
				page: 1,
				limit: 20,
				total: 0,
				totalPages: 0
			});
		});

		it('should reject invalid page, invalid limit, and ownership filter query params with 400', async () => {
			const badUrls = [
				'http://localhost:3000/api/transcripts?page=0',
				'http://localhost:3000/api/transcripts?page=-2',
				'http://localhost:3000/api/transcripts?page=abc',
				'http://localhost:3000/api/transcripts?limit=0',
				'http://localhost:3000/api/transcripts?limit=101',
				'http://localhost:3000/api/transcripts?limit=xyz',
				`http://localhost:3000/api/transcripts?user_id=${userAId}`
			];

			for (const badUrl of badUrls) {
				const res = await handleRequest(
					new Request(badUrl, {
						method: 'GET',
						headers: { Cookie: userBCookie }
					})
				);
				expect(res.status).toBe(400);
			}
		});

		it('should NOT expose raw_text, internal error_message, or extraction attempts in listing items', async () => {
			const res = await handleRequest(
				new Request('http://localhost:3000/api/transcripts?page=1&limit=20', {
					method: 'GET',
					headers: { Cookie: userACookie }
				})
			);
			expect(res.status).toBe(200);
			const data = (await res.json()) as any;
			expect(data.items.length).toBeGreaterThan(0);

			for (const item of data.items) {
				expect(item.id).toBeDefined();
				expect(item.status).toBeDefined();
				expect(item.created_at).toBeDefined();
				expect(item.updated_at).toBeDefined();
				expect(typeof item.user_story_count).toBe('number');
				// Must never expose raw transcript text or internal error details
				expect(item.raw_text).toBeUndefined();
				expect(item.rawText).toBeUndefined();
				expect(item.error_message).toBeUndefined();
				expect(item.errorMessage).toBeUndefined();
				expect(item.extractionRuns).toBeUndefined();
				expect(item.extraction_runs).toBeUndefined();
			}
		});
	});
});
