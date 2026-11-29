import { eq, desc, and, sql } from 'drizzle-orm';
import { db } from './db';
import {
	transcripts,
	userStories,
	acceptanceCriteria,
	userStoryStatusEnum,
	extractionRuns,
	extractionAttempts,
	users
} from './db/schema';
import {
	processTranscript,
	type ProcessTranscriptOptions,
	type ProcessTranscriptResult
} from './services/extractor';
import {
	hashPassword,
	defaultPasswordVerifier,
	type PasswordVerifier,
	isValidEmail,
	isValidPassword,
	buildSessionCookie,
	buildClearSessionCookie,
	parseCookies,
	SESSION_COOKIE_NAME,
	DUMMY_ARGON2ID_HASH
} from './utils/auth';
import {
	getCsrfMasterKey,
	deriveRawCsrfToken,
	verifyCsrfTokenHash
} from './utils/csrf';
import { createSession, revokeSessionByRawToken } from './services/auth';
import {
	authenticateRequest,
	requireAuth,
	requireCsrf,
	type SessionContext
} from './middleware/auth';
import { checkTranscriptOwnership } from './middleware/ownership';
import { isOriginAllowed, buildCorsHeaders, checkRateLimit } from './utils/security';

const port = Number(Bun.env.PORT) || 3000;
const MAX_TRANSCRIPTS_PAGE_LIMIT = 100;

export function jsonResponse(
	data: unknown,
	status = 200,
	customHeaders?: Record<string, string>,
	origin: string | null = null
): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json',
			...buildCorsHeaders(origin),
			...(customHeaders || {})
		}
	});
}

// Allowed state transitions for user stories
// draft -> edited, approved, rejected
// edited -> approved, rejected
// approved -> edited, rejected (allows re-opening or correcting)
// rejected -> edited, approved (allows re-opening or correcting)
export const VALID_STATUS_TRANSITIONS: Record<string, string[]> = {
	draft: ['edited', 'approved', 'rejected'],
	edited: ['approved', 'rejected'],
	approved: ['edited', 'rejected'],
	rejected: ['edited', 'approved']
};

export interface RequestContextOptions {
	passwordVerifier?: PasswordVerifier;
	transcriptProcessor?: (
		transcriptId: number,
		options?: ProcessTranscriptOptions
	) => Promise<ProcessTranscriptResult>;
}

function findUnknownKeys(
	obj: Record<string, unknown>,
	allowedKeys: ReadonlySet<string>
): string[] {
	return Object.keys(obj).filter((k) => !allowedKeys.has(k));
}

async function requireAuthenticatedMutation(
	req: Request
): Promise<
	| { success: true; context: SessionContext }
	| { success: false; status: 401 | 403; error: string }
> {
	const auth = await requireAuth(req);
	if (!auth.success) {
		return auth;
	}

	const origin = req.headers.get('origin');
	if (!isOriginAllowed(origin)) {
		return { success: false, status: 403, error: 'Forbidden: origin not allowed or missing' };
	}

	const csrf = requireCsrf(req, auth.context);
	if (!csrf.success) {
		return csrf;
	}

	return { success: true, context: auth.context };
}

export async function handleRequest(req: Request, options: RequestContextOptions = {}): Promise<Response> {
	const passwordVerifier = options.passwordVerifier || defaultPasswordVerifier;
	const transcriptProcessor = options.transcriptProcessor || processTranscript;
	const url = new URL(req.url);
	const { pathname } = url;
	const requestOrigin = req.headers.get('origin');

	const respond = (
		data: unknown,
		status = 200,
		customHeaders?: Record<string, string>
	): Response => jsonResponse(data, status, customHeaders, requestOrigin);

	// Handle CORS Preflight
	if (req.method === 'OPTIONS') {
		if (!isOriginAllowed(requestOrigin)) {
			return respond({ error: 'Forbidden: origin not allowed or missing' }, 403);
		}
		return new Response(null, {
			status: 204,
			headers: buildCorsHeaders(requestOrigin)
		});
	}

	// -------------------------------------------------------------
	// AUTHENTICATION ROUTES (Phase 2)
	// -------------------------------------------------------------

	// POST /api/auth/register
	if (req.method === 'POST' && pathname === '/api/auth/register') {
		const origin = req.headers.get('origin');
		if (!isOriginAllowed(origin)) {
			return respond({ error: 'Forbidden: origin not allowed or missing' }, 403);
		}

		// Rate limiting: max 10 registrations per minute per IP
		const clientIp = req.headers.get('x-forwarded-for') || 'local';
		const rateCheck = checkRateLimit(`register:${clientIp}`, { maxRequests: 10, windowMs: 60 * 1000 });
		if (!rateCheck.allowed) {
			return respond({ error: 'Too many registration requests. Please try again later.' }, 429);
		}

		let body: Record<string, unknown>;
		try {
			body = (await req.json()) as Record<string, unknown>;
		} catch {
			return respond({ error: 'Invalid JSON body' }, 400);
		}

		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return respond({ error: 'Request body must be an object' }, 400);
		}

		// Strict field validation: allow only 'email' and 'password'
		const allowedKeys = new Set(['email', 'password']);
		const bodyKeys = Object.keys(body);
		const unknownKeys = bodyKeys.filter((k) => !allowedKeys.has(k));
		if (unknownKeys.length > 0) {
			return respond(
				{ error: `Prohibited or unknown field(s) in registration request: ${unknownKeys.join(', ')}` },
				400
			);
		}

		const { email, password } = body;
		if (!isValidEmail(email)) {
			return respond({ error: 'Invalid email address' }, 400);
		}

		if (!isValidPassword(password)) {
			return respond({ error: 'Password must be between 8 and 128 characters' }, 400);
		}

		// Check duplicate email
		const existingUser = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, email.trim().toLowerCase()))
			.limit(1);

		if (existingUser.length > 0) {
			return respond({ error: 'An account with this email already exists' }, 409);
		}

		try {
			const passwordHash = await hashPassword(password);
			const [newUser] = await db
				.insert(users)
				.values({
					email: email.trim().toLowerCase(),
					passwordHash,
					role: 'user', // Always assigned server-side
					isActive: true
				})
				.returning({
					id: users.id,
					email: users.email,
					role: users.role,
					isActive: users.isActive,
					createdAt: users.createdAt
				});

			return respond(newUser, 201);
		} catch (error) {
			console.error('Registration database error:', error);
			return respond({ error: 'Failed to register account' }, 500);
		}
	}

	// POST /api/auth/login
	if (req.method === 'POST' && pathname === '/api/auth/login') {
		const origin = req.headers.get('origin');
		if (!isOriginAllowed(origin)) {
			return respond({ error: 'Forbidden: origin not allowed or missing' }, 403);
		}

		// Rate limiting: max 15 login attempts per minute per IP
		const clientIp = req.headers.get('x-forwarded-for') || 'local';
		const rateCheck = checkRateLimit(`login:${clientIp}`, { maxRequests: 15, windowMs: 60 * 1000 });
		if (!rateCheck.allowed) {
			return respond({ error: 'Too many login attempts. Please try again later.' }, 429);
		}

		let body: Record<string, unknown>;
		try {
			body = (await req.json()) as Record<string, unknown>;
		} catch {
			return respond({ error: 'Invalid JSON body' }, 400);
		}

		const { email, password } = body;
		if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
			return respond({ error: 'Email and password are required' }, 400);
		}

		// Look up user
		const matchingUsers = await db
			.select()
			.from(users)
			.where(eq(users.email, email.trim().toLowerCase()))
			.limit(1);

		// If user does not exist, verify against pre-computed dummy hash to equalize timing
		if (matchingUsers.length === 0) {
			await passwordVerifier(password, DUMMY_ARGON2ID_HASH);
			return respond({ error: 'Invalid email or password' }, 401);
		}

		const foundUser = matchingUsers[0];

		// Always verify password against stored hash first
		const isPasswordValid = await passwordVerifier(password, foundUser.passwordHash);

		// Reject if password is invalid OR if account is inactive
		// Returning the identical generic error to prevent enumeration of account status
		if (!isPasswordValid || !foundUser.isActive) {
			return respond({ error: 'Invalid email or password' }, 401);
		}

		try {
			// Create session and set cookie
			const { rawToken } = await createSession(foundUser.id);
			const cookieHeader = buildSessionCookie(rawToken);

			return respond(
				{
					user: {
						id: foundUser.id,
						email: foundUser.email,
						role: foundUser.role,
						isActive: foundUser.isActive,
						createdAt: foundUser.createdAt
					}
				},
				200,
				{ 'Set-Cookie': cookieHeader }
			);
		} catch (error) {
			console.error('Login session creation error:', error);
			return respond({ error: 'Failed to process login' }, 500);
		}
	}

	// POST /api/auth/logout
	if (req.method === 'POST' && pathname === '/api/auth/logout') {
		if (!isOriginAllowed(requestOrigin)) {
			return respond({ error: 'Forbidden: origin not allowed or missing' }, 403);
		}

		const cookieHeader = req.headers.get('cookie');
		const cookies = parseCookies(cookieHeader);
		const rawToken = cookies[SESSION_COOKIE_NAME];

		if (rawToken) {
			const auth = await requireAuth(req);
			if (auth.success) {
				const csrf = requireCsrf(req, auth.context);
				if (!csrf.success) {
					return respond({ error: csrf.error }, csrf.status);
				}
				await revokeSessionByRawToken(rawToken);
			}
		}

		const clearCookie = buildClearSessionCookie();
		return respond({ message: 'Logged out successfully' }, 200, {
			'Set-Cookie': clearCookie
		});
	}

	// GET /api/auth/me
	if (req.method === 'GET' && pathname === '/api/auth/me') {
		const auth = await authenticateRequest(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		return respond({ user: auth.context.user }, 200, {
			'Cache-Control': 'private, no-store'
		});
	}

	// GET /api/csrf-token
	if (req.method === 'GET' && pathname === '/api/csrf-token') {
		const auth = await requireAuth(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		if (!auth.context.csrfTokenHash) {
			return respond({ error: 'Forbidden: invalid session CSRF state' }, 403);
		}

		try {
			const rawCsrfToken = deriveRawCsrfToken(
				auth.context.sessionId,
				auth.context.sessionTokenHash
			);

			if (!verifyCsrfTokenHash(rawCsrfToken, auth.context.csrfTokenHash)) {
				return respond(
					{ error: 'Forbidden: CSRF token verification failed; please reauthenticate' },
					403
				);
			}

			return respond({ csrf_token: rawCsrfToken }, 200, {
				'Cache-Control': 'private, no-store'
			});
		} catch (error) {
			console.error('CSRF token derivation error:', error);
			return respond({ error: 'CSRF service unavailable' }, 500);
		}
	}

	// GET /api/transcripts (paginated, ownership-scoped listing)
	if (req.method === 'GET' && pathname === '/api/transcripts') {
		const auth = await requireAuth(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		// Reject unexpected or ownership-override query parameters (e.g. user_id, userId, owner_id)
		const allowedParams = new Set(['page', 'limit']);
		const unknownParams: string[] = [];
		for (const key of url.searchParams.keys()) {
			if (!allowedParams.has(key)) {
				unknownParams.push(key);
			}
		}
		if (unknownParams.length > 0) {
			return respond(
				{ error: `Prohibited or unknown query parameter(s): ${unknownParams.join(', ')}` },
				400
			);
		}

		const rawPage = url.searchParams.get('page');
		const rawLimit = url.searchParams.get('limit');

		let page = 1;
		if (rawPage !== null) {
			if (!/^\d+$/.test(rawPage) || Number(rawPage) < 1) {
				return respond({ error: 'page must be a positive integer' }, 400);
			}
			page = Number(rawPage);
		}

		let limit = 20;
		if (rawLimit !== null) {
			if (
				!/^\d+$/.test(rawLimit) ||
				Number(rawLimit) < 1 ||
				Number(rawLimit) > MAX_TRANSCRIPTS_PAGE_LIMIT
			) {
				return respond(
					{ error: `limit must be an integer between 1 and ${MAX_TRANSCRIPTS_PAGE_LIMIT}` },
					400
				);
			}
			limit = Number(rawLimit);
		}

		try {
			const ownerFilter = eq(transcripts.userId, auth.context.user.id);
			const [countRow] = await db
				.select({ total: sql<number>`COUNT(*)::int` })
				.from(transcripts)
				.where(ownerFilter);

			const total = Number(countRow?.total ?? 0);
			const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
			const offset = (page - 1) * limit;

			// Single query with correlated count subquery (zero N+1, excludes raw_text and internal errors)
			const rows = await db
				.select({
					id: transcripts.id,
					originalFilename: transcripts.originalFilename,
					status: transcripts.status,
					createdAt: transcripts.createdAt,
					updatedAt: transcripts.updatedAt,
					userStoryCount: sql<number>`(SELECT COUNT(*)::int FROM "user_stories" WHERE "user_stories"."transcript_id" = "transcripts"."id")`
				})
				.from(transcripts)
				.where(ownerFilter)
				.orderBy(desc(transcripts.createdAt), desc(transcripts.id))
				.limit(limit)
				.offset(offset);

			const items = rows.map((row) => ({
				id: row.id,
				original_filename: row.originalFilename,
				status: row.status,
				user_story_count: Number(row.userStoryCount ?? 0),
				created_at: row.createdAt,
				updated_at: row.updatedAt
			}));

			return respond(
				{
					items,
					pagination: {
						page,
						limit,
						total,
						totalPages
					}
				},
				200,
				{ 'Cache-Control': 'private, no-store' }
			);
		} catch (error) {
			console.error('Database error on GET /api/transcripts:', error);
			return respond({ error: 'Failed to list transcripts' }, 500);
		}
	}

	// POST /api/transcripts
	if (req.method === 'POST' && pathname === '/api/transcripts') {
		const guard = await requireAuthenticatedMutation(req);
		if (!guard.success) {
			return respond({ error: guard.error }, guard.status);
		}
		const auth = guard;

		let body: Record<string, unknown>;
		try {
			body = (await req.json()) as Record<string, unknown>;
		} catch {
			return respond({ error: 'Invalid JSON body' }, 400);
		}

		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return respond({ error: 'Request body must be an object' }, 400);
		}

		// Strict field validation: reject ownership injection (user_id, userId, owner_id, etc.) or unknown fields
		const unknownKeys = findUnknownKeys(body, new Set(['raw_text', 'original_filename']));
		if (unknownKeys.length > 0) {
			return respond(
				{ error: `Prohibited or unknown field(s) in request: ${unknownKeys.join(', ')}` },
				400
			);
		}

		if (typeof body.raw_text !== 'string' || body.raw_text.trim() === '') {
			return respond({ error: 'raw_text is required and cannot be empty' }, 400);
		}

		if (
			body.original_filename !== undefined &&
			body.original_filename !== null &&
			typeof body.original_filename !== 'string'
		) {
			return respond({ error: 'original_filename must be a string or null' }, 400);
		}

		try {
			const [newTranscript] = await db
				.insert(transcripts)
				.values({
					userId: auth.context.user.id,
					rawText: body.raw_text,
					originalFilename:
						typeof body.original_filename === 'string'
							? body.original_filename
							: null
				})
				.returning({
					id: transcripts.id,
					status: transcripts.status
				});

			return respond(newTranscript, 201);
		} catch (error) {
			console.error('Database error on POST /api/transcripts:', error);
			return respond({ error: 'Failed to create transcript' }, 500);
		}
	}

	// POST /api/transcripts/:id/process
	const processMatch = pathname.match(/^\/api\/transcripts\/([^/]+)\/process$/);
	if (req.method === 'POST' && processMatch) {
		const auth = await requireAuthenticatedMutation(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		const id = Number(processMatch[1]);
		if (isNaN(id) || !Number.isInteger(id) || id <= 0) {
			return respond({ error: 'Invalid transcript ID' }, 400);
		}

		// Verify ownership BEFORE triggering any AI processing or stale-run recovery
		const ownership = await checkTranscriptOwnership(id, auth.context.user.id);
		if (ownership.status !== 'owned') {
			return respond({ error: 'Transcript not found' }, 404);
		}

		try {
			const result = await transcriptProcessor(id, {
				ownerUserId: auth.context.user.id
			});
			return respond(result, 200);
		} catch (error: any) {
			if (error?.statusCode === 404 || error?.message?.includes('not found')) {
				return respond({ error: 'Transcript not found' }, 404);
			}
			if (error?.statusCode === 409 || error?.message?.includes('currently being processed')) {
				return respond({ error: error.message }, 409);
			}
			console.error(`Error processing transcript ${id}:`, error);
			return respond({ error: error?.message || 'Processing failed' }, 500);
		}
	}

	// GET /api/transcripts/:id
	const transcriptMatch = pathname.match(/^\/api\/transcripts\/([^/]+)$/);
	if (req.method === 'GET' && transcriptMatch) {
		const auth = await requireAuth(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		const id = Number(transcriptMatch[1]);
		if (isNaN(id) || !Number.isInteger(id) || id <= 0) {
			return respond({ error: 'Invalid transcript ID' }, 400);
		}

		try {
			// Single owner-scoped query: non-existent and foreign-owned both return 404
			const transcript = await db.query.transcripts.findFirst({
				where: and(eq(transcripts.id, id), eq(transcripts.userId, auth.context.user.id)),
				with: {
					userStories: {
						with: {
							acceptanceCriteria: {
								orderBy: (acceptanceCriteria, { asc }) => [
									asc(acceptanceCriteria.sortOrder)
								]
							}
						}
					},
					extractionRuns: {
						orderBy: [desc(extractionRuns.runNumber)],
						with: {
							attempts: {
								orderBy: (attempts, { asc }) => [asc(attempts.attemptNumber)]
							}
						}
					}
				}
			});

			if (!transcript) {
				return respond({ error: 'Transcript not found' }, 404);
			}

			// Compute lifetime token usage & cost across all historical runs
			let lifetimePromptTokens: number | null = 0;
			let lifetimeCompletionTokens: number | null = 0;
			let lifetimeTotalTokens: number | null = 0;
			let lifetimeCostUsd: number | null = 0;

			const runs = transcript.extractionRuns || [];
			for (const r of runs) {
				for (const a of r.attempts || []) {
					if (a.promptTokens !== null) lifetimePromptTokens = (lifetimePromptTokens ?? 0) + a.promptTokens;
					if (a.completionTokens !== null) lifetimeCompletionTokens = (lifetimeCompletionTokens ?? 0) + a.completionTokens;
					if (a.totalTokens !== null) lifetimeTotalTokens = (lifetimeTotalTokens ?? 0) + a.totalTokens;

					if (a.estimatedCostUsd !== null && lifetimeCostUsd !== null) {
						lifetimeCostUsd += a.estimatedCostUsd;
					} else if (a.status === 'success' || a.status === 'parse_error') {
						lifetimeCostUsd = null;
					}
				}
			}

			// Latest run stats
			const latestRun = runs[0] || null;
			let latestPromptTokens: number | null = 0;
			let latestCompletionTokens: number | null = 0;
			let latestTotalTokens: number | null = 0;
			let latestCostUsd: number | null = 0;

			if (latestRun) {
				for (const a of latestRun.attempts || []) {
					if (a.promptTokens !== null) latestPromptTokens = (latestPromptTokens ?? 0) + a.promptTokens;
					if (a.completionTokens !== null) latestCompletionTokens = (latestCompletionTokens ?? 0) + a.completionTokens;
					if (a.totalTokens !== null) latestTotalTokens = (latestTotalTokens ?? 0) + a.totalTokens;

					if (a.estimatedCostUsd !== null && latestCostUsd !== null) {
						latestCostUsd += a.estimatedCostUsd;
					} else if (a.status === 'success' || a.status === 'parse_error') {
						latestCostUsd = null;
					}
				}
			} else {
				latestPromptTokens = null;
				latestCompletionTokens = null;
				latestTotalTokens = null;
				latestCostUsd = null;
			}

			return respond(
				{
					...transcript,
					usage_summary: {
						latest_run: latestRun
							? {
									run_id: latestRun.id,
									run_number: latestRun.runNumber,
									status: latestRun.status,
									prompt_tokens: latestPromptTokens,
									completion_tokens: latestCompletionTokens,
									total_tokens: latestTotalTokens,
									estimated_cost_usd: latestCostUsd !== null ? Number(latestCostUsd.toFixed(6)) : null
							  }
							: null,
						lifetime: {
							total_runs: runs.length,
							prompt_tokens: lifetimePromptTokens,
							completion_tokens: lifetimeCompletionTokens,
							total_tokens: lifetimeTotalTokens,
							estimated_cost_usd: lifetimeCostUsd !== null ? Number(lifetimeCostUsd.toFixed(6)) : null
						}
					}
				},
				200
			);
		} catch (error) {
			console.error(`Database error on GET /api/transcripts/${id}:`, error);
			return respond({ error: 'Failed to fetch transcript' }, 500);
		}
	}

	// PATCH /api/user-stories/:id/status
	const storyStatusMatch = pathname.match(/^\/api\/user-stories\/([^/]+)\/status$/);
	if (req.method === 'PATCH' && storyStatusMatch) {
		const auth = await requireAuthenticatedMutation(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		const id = Number(storyStatusMatch[1]);
		if (isNaN(id) || !Number.isInteger(id) || id <= 0) {
			return respond({ error: 'Invalid user story ID' }, 400);
		}

		let body: Record<string, unknown>;
		try {
			body = (await req.json()) as Record<string, unknown>;
		} catch {
			return respond({ error: 'Invalid JSON body' }, 400);
		}

		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return respond({ error: 'Request body must be an object' }, 400);
		}

		const unknownKeys = findUnknownKeys(body, new Set(['status']));
		if (unknownKeys.length > 0) {
			return respond(
				{ error: `Prohibited or unknown field(s) in request: ${unknownKeys.join(', ')}` },
				400
			);
		}

		if (typeof body.status !== 'string' || body.status.trim() === '') {
			return respond({ error: 'status is required and must be a string' }, 400);
		}

		const targetStatus = body.status.trim().toLowerCase();
		const validStatuses: string[] = userStoryStatusEnum.enumValues;
		if (!validStatuses.includes(targetStatus)) {
			return respond(
				{
					error: `Invalid status: '${body.status}'. Valid statuses are: ${validStatuses.join(', ')}`
				},
				400
			);
		}

		try {
			// Atomic relational ownership check + status transition in one transaction (no TOCTOU)
			const txResult = await db.transaction(async (tx) => {
				const rows = await tx
					.select({ story: userStories })
					.from(userStories)
					.innerJoin(transcripts, eq(userStories.transcriptId, transcripts.id))
					.where(and(eq(userStories.id, id), eq(transcripts.userId, auth.context.user.id)))
					.for('update');

				const existingStory = rows[0]?.story;
				if (!existingStory) {
					return { kind: 'not_found' as const };
				}

				if (existingStory.status === targetStatus) {
					return { kind: 'ok' as const, story: existingStory };
				}

				const allowedTransitions = VALID_STATUS_TRANSITIONS[existingStory.status || 'draft'] || [];
				if (!allowedTransitions.includes(targetStatus)) {
					return {
						kind: 'invalid_transition' as const,
						error: `Invalid status transition from '${existingStory.status}' to '${targetStatus}'. Allowed transitions: ${allowedTransitions.join(', ') || 'none'}`
					};
				}

				const [updatedStory] = await tx
					.update(userStories)
					.set({
						status: targetStatus as (typeof userStoryStatusEnum.enumValues)[number],
						updatedAt: new Date()
					})
					.where(eq(userStories.id, existingStory.id))
					.returning();

				return { kind: 'ok' as const, story: updatedStory };
			});

			if (txResult.kind === 'not_found') {
				return respond({ error: 'User story not found' }, 404);
			}
			if (txResult.kind === 'invalid_transition') {
				return respond({ error: txResult.error }, 400);
			}

			return respond(txResult.story, 200);
		} catch (error) {
			console.error(`Database error on PATCH /api/user-stories/${id}/status:`, error);
			return respond({ error: 'Failed to update user story status' }, 500);
		}
	}

	// PATCH /api/user-stories/:id
	const storyUpdateMatch = pathname.match(/^\/api\/user-stories\/([^/]+)$/);
	if (req.method === 'PATCH' && storyUpdateMatch) {
		const auth = await requireAuthenticatedMutation(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		const id = Number(storyUpdateMatch[1]);
		if (isNaN(id) || !Number.isInteger(id) || id <= 0) {
			return respond({ error: 'Invalid user story ID' }, 400);
		}

		let body: Record<string, unknown>;
		try {
			body = (await req.json()) as Record<string, unknown>;
		} catch {
			return respond({ error: 'Invalid JSON body' }, 400);
		}

		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return respond({ error: 'Request body must be an object' }, 400);
		}

		const unknownKeys = findUnknownKeys(body, new Set(['role', 'feature', 'benefit']));
		if (unknownKeys.length > 0) {
			return respond(
				{ error: `Prohibited or unknown field(s) in request: ${unknownKeys.join(', ')}` },
				400
			);
		}

		const hasRole = 'role' in body;
		const hasFeature = 'feature' in body;
		const hasBenefit = 'benefit' in body;

		if (!hasRole && !hasFeature && !hasBenefit) {
			return respond(
				{ error: 'At least one field (role, feature, benefit) must be provided for update' },
				400
			);
		}

		const updateData: {
			role?: string;
			feature?: string;
			benefit?: string;
			status?: (typeof userStoryStatusEnum.enumValues)[number];
			updatedAt: Date;
		} = {
			updatedAt: new Date()
		};

		if (hasRole) {
			if (typeof body.role !== 'string' || body.role.trim() === '') {
				return respond({ error: 'role must be a non-empty string' }, 400);
			}
			updateData.role = body.role.trim();
		}

		if (hasFeature) {
			if (typeof body.feature !== 'string' || body.feature.trim() === '') {
				return respond({ error: 'feature must be a non-empty string' }, 400);
			}
			updateData.feature = body.feature.trim();
		}

		if (hasBenefit) {
			if (typeof body.benefit !== 'string' || body.benefit.trim() === '') {
				return respond({ error: 'benefit must be a non-empty string' }, 400);
			}
			updateData.benefit = body.benefit.trim();
		}

		try {
			// Atomic relational ownership check + update in one transaction (no TOCTOU)
			const updatedStory = await db.transaction(async (tx) => {
				const rows = await tx
					.select({ story: userStories })
					.from(userStories)
					.innerJoin(transcripts, eq(userStories.transcriptId, transcripts.id))
					.where(and(eq(userStories.id, id), eq(transcripts.userId, auth.context.user.id)))
					.for('update');

				const existingStory = rows[0]?.story;
				if (!existingStory) {
					return null;
				}

				const scopedUpdate = { ...updateData };
				// If current story is 'draft', editing content automatically flags it as 'edited'
				if (existingStory.status === 'draft') {
					scopedUpdate.status = 'edited';
				}

				const [updated] = await tx
					.update(userStories)
					.set(scopedUpdate)
					.where(eq(userStories.id, existingStory.id))
					.returning();

				return updated;
			});

			if (!updatedStory) {
				return respond({ error: 'User story not found' }, 404);
			}

			return respond(updatedStory, 200);
		} catch (error) {
			console.error(`Database error on PATCH /api/user-stories/${id}:`, error);
			return respond({ error: 'Failed to update user story' }, 500);
		}
	}

	// PUT /api/user-stories/:id/acceptance-criteria
	const criteriaUpdateMatch = pathname.match(/^\/api\/user-stories\/([^/]+)\/acceptance-criteria$/);
	if (req.method === 'PUT' && criteriaUpdateMatch) {
		const auth = await requireAuthenticatedMutation(req);
		if (!auth.success) {
			return respond({ error: auth.error }, auth.status);
		}

		const id = Number(criteriaUpdateMatch[1]);
		if (isNaN(id) || !Number.isInteger(id) || id <= 0) {
			return respond({ error: 'Invalid user story ID' }, 400);
		}

		let body: Record<string, unknown>;
		try {
			body = (await req.json()) as Record<string, unknown>;
		} catch {
			return respond({ error: 'Invalid JSON body' }, 400);
		}

		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			return respond({ error: 'Request body must be an object' }, 400);
		}

		const unknownBodyKeys = findUnknownKeys(body, new Set(['acceptance_criteria']));
		if (unknownBodyKeys.length > 0) {
			return respond(
				{ error: `Prohibited or unknown field(s) in request: ${unknownBodyKeys.join(', ')}` },
				400
			);
		}

		if (!Array.isArray(body.acceptance_criteria)) {
			return respond(
				{ error: 'acceptance_criteria must be an array of criteria items' },
				400
			);
		}

		const rawCriteria = body.acceptance_criteria;
		if (rawCriteria.length === 0) {
			return respond(
				{ error: 'acceptance_criteria array cannot be empty (minimum 1 criteria required)' },
				400
			);
		}

		const allowedCriteriaKeys = new Set([
			'given',
			'given_text',
			'when',
			'when_text',
			'then',
			'then_text',
			'sort_order'
		]);

		const validatedCriteria: Array<{
			givenText: string;
			whenText: string;
			thenText: string;
			sortOrder: number;
		}> = [];

		for (let i = 0; i < rawCriteria.length; i++) {
			const item = rawCriteria[i];
			const itemIndex = i + 1;

			if (!item || typeof item !== 'object' || Array.isArray(item)) {
				return respond(
					{ error: `acceptance_criteria item at index ${itemIndex} must be an object` },
					400
				);
			}

			const unknownItemKeys = findUnknownKeys(item as Record<string, unknown>, allowedCriteriaKeys);
			if (unknownItemKeys.length > 0) {
				return respond(
					{
						error: `Prohibited or unknown field(s) in acceptance_criteria item ${itemIndex}: ${unknownItemKeys.join(', ')}`
					},
					400
				);
			}

			const given = (item as any).given ?? (item as any).given_text;
			const when = (item as any).when ?? (item as any).when_text;
			const then = (item as any).then ?? (item as any).then_text;
			const explicitSortOrder = (item as any).sort_order;

			if (typeof given !== 'string' || given.trim() === '') {
				return respond(
					{ error: `Item ${itemIndex}: 'given' (or 'given_text') is required and cannot be empty` },
					400
				);
			}

			if (typeof when !== 'string' || when.trim() === '') {
				return respond(
					{ error: `Item ${itemIndex}: 'when' (or 'when_text') is required and cannot be empty` },
					400
				);
			}

			if (typeof then !== 'string' || then.trim() === '') {
				return respond(
					{ error: `Item ${itemIndex}: 'then' (or 'then_text') is required and cannot be empty` },
					400
				);
			}

			let sortOrder = itemIndex;
			if (explicitSortOrder !== undefined && explicitSortOrder !== null) {
				const parsedSort = Number(explicitSortOrder);
				if (Number.isInteger(parsedSort) && parsedSort > 0) {
					sortOrder = parsedSort;
				}
			}

			validatedCriteria.push({
				givenText: given.trim(),
				whenText: when.trim(),
				thenText: then.trim(),
				sortOrder
			});
		}

		try {
			// Atomic relational ownership check + replacement within db.transaction (no TOCTOU)
			const insertedCriteria = await db.transaction(async (tx) => {
				const rows = await tx
					.select({ story: userStories })
					.from(userStories)
					.innerJoin(transcripts, eq(userStories.transcriptId, transcripts.id))
					.where(and(eq(userStories.id, id), eq(transcripts.userId, auth.context.user.id)))
					.for('update');

				const existingStory = rows[0]?.story;
				if (!existingStory) {
					return null;
				}

				await tx
					.delete(acceptanceCriteria)
					.where(eq(acceptanceCriteria.userStoryId, existingStory.id));

				const inserted = await tx
					.insert(acceptanceCriteria)
					.values(
						validatedCriteria.map((c) => ({
							userStoryId: existingStory.id,
							givenText: c.givenText,
							whenText: c.whenText,
							thenText: c.thenText,
							sortOrder: c.sortOrder
						}))
					)
					.returning();

				// Update user story status to 'edited' if it was 'draft', and update its timestamp
				const storyUpdate: { updatedAt: Date; status?: (typeof userStoryStatusEnum.enumValues)[number] } = {
					updatedAt: new Date()
				};
				if (existingStory.status === 'draft') {
					storyUpdate.status = 'edited';
				}

				await tx
					.update(userStories)
					.set(storyUpdate)
					.where(eq(userStories.id, existingStory.id));

				return inserted;
			});

			if (!insertedCriteria) {
				return respond({ error: 'User story not found' }, 404);
			}

			return respond(
				{
					user_story_id: id,
					acceptance_criteria: insertedCriteria.sort(
						(a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
					)
				},
				200
			);
		} catch (error) {
			console.error(`Database error on PUT /api/user-stories/${id}/acceptance-criteria:`, error);
			return respond({ error: 'Failed to update acceptance criteria' }, 500);
		}
	}

	return respond({ error: 'Not Found' }, 404);
}

// Start Bun server only if this file is executed directly (not imported by test runner)
if (import.meta.main) {
	// Fail fast at startup if CSRF_MASTER_KEY is missing or malformed
	getCsrfMasterKey();
	Bun.serve({
		port,
		fetch: (req) => handleRequest(req)
	});
	console.log(`Server running at http://localhost:${port}`);
}
