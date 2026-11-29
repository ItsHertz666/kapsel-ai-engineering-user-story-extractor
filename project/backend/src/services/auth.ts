import { randomUUID } from 'node:crypto';
import { eq, and, gt } from 'drizzle-orm';
import { db } from '../db';
import { users, sessions } from '../db/schema';
import {
	generateRawSessionToken,
	sha256Hex,
	SESSION_TTL_SECONDS
} from '../utils/auth';
import { deriveRawCsrfToken, hashCsrfToken } from '../utils/csrf';

export interface AuthenticatedUser {
	id: string;
	email: string;
	role: 'user' | 'admin';
	isActive: boolean;
	createdAt: Date;
	updatedAt: Date;
}

export interface SessionContext {
	sessionId: string;
	sessionTokenHash: string;
	csrfTokenHash: string | null;
	user: AuthenticatedUser;
}

/**
 * Create a new session for a user with a deterministically derived session-bound CSRF token hash.
 * Returns the raw session token (for HttpOnly cookie), session ID, expiry, and raw CSRF token.
 */
export async function createSession(
	userId: string,
	ttlSeconds = SESSION_TTL_SECONDS
): Promise<{ rawToken: string; sessionId: string; expiresAt: Date; rawCsrfToken: string }> {
	const sessionId = randomUUID();
	const rawToken = generateRawSessionToken();
	const sessionTokenHash = sha256Hex(rawToken);
	const rawCsrfToken = deriveRawCsrfToken(sessionId, sessionTokenHash);
	const csrfTokenHash = hashCsrfToken(rawCsrfToken);
	const now = new Date();
	const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

	const [created] = await db
		.insert(sessions)
		.values({
			id: sessionId,
			userId,
			sessionTokenHash,
			csrfTokenHash,
			createdAt: now,
			expiresAt,
			lastActivityAt: now
		})
		.returning({ id: sessions.id, expiresAt: sessions.expiresAt });

	return {
		rawToken,
		sessionId: created.id,
		expiresAt: created.expiresAt,
		rawCsrfToken
	};
}

/**
 * Atomically rotate a session's token hash and bound CSRF token hash.
 * Immediately invalidates the previous session token and previous CSRF token.
 */
export async function rotateSession(
	sessionId: string,
	ttlSeconds = SESSION_TTL_SECONDS
): Promise<{ rawToken: string; sessionId: string; expiresAt: Date; rawCsrfToken: string } | null> {
	const rawToken = generateRawSessionToken();
	const newSessionTokenHash = sha256Hex(rawToken);
	const newRawCsrfToken = deriveRawCsrfToken(sessionId, newSessionTokenHash);
	const newCsrfTokenHash = hashCsrfToken(newRawCsrfToken);
	const now = new Date();
	const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

	const updated = await db.transaction(async (tx) => {
		return await tx
			.update(sessions)
			.set({
				sessionTokenHash: newSessionTokenHash,
				csrfTokenHash: newCsrfTokenHash,
				expiresAt,
				lastActivityAt: now
			})
			.where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, now)))
			.returning({ id: sessions.id, expiresAt: sessions.expiresAt });
	});

	const rotatedRow = updated[0];
	if (!rotatedRow) {
		return null;
	}

	return {
		rawToken,
		sessionId: rotatedRow.id,
		expiresAt: rotatedRow.expiresAt,
		rawCsrfToken: newRawCsrfToken
	};
}

/**
 * Validate a raw session token.
 * Hashes the token, looks up the active session in PostgreSQL, verifies user existence and active status.
 * Updates last_activity_at when valid.
 */
export async function validateSession(rawToken: string): Promise<SessionContext | null> {
	if (!rawToken || typeof rawToken !== 'string') return null;

	const tokenHash = sha256Hex(rawToken);
	const now = new Date();

	// Find non-expired session matching the hash
	const matchingSessions = await db
		.select({
			sessionId: sessions.id,
			sessionTokenHash: sessions.sessionTokenHash,
			csrfTokenHash: sessions.csrfTokenHash,
			userId: sessions.userId,
			expiresAt: sessions.expiresAt,
			user: {
				id: users.id,
				email: users.email,
				role: users.role,
				isActive: users.isActive,
				createdAt: users.createdAt,
				updatedAt: users.updatedAt
			}
		})
		.from(sessions)
		.innerJoin(users, eq(sessions.userId, users.id))
		.where(
			and(
				eq(sessions.sessionTokenHash, tokenHash),
				gt(sessions.expiresAt, now)
			)
		)
		.limit(1);

	if (matchingSessions.length === 0) {
		return null;
	}

	const found = matchingSessions[0];

	// Verify account is active directly from DB
	if (!found.user.isActive) {
		return null;
	}

	// Update last_activity_at (best-effort, non-blocking)
	await db
		.update(sessions)
		.set({ lastActivityAt: new Date() })
		.where(eq(sessions.id, found.sessionId))
		.catch((err) => {
			console.error('Failed to update session last_activity_at:', err);
		});

	return {
		sessionId: found.sessionId,
		sessionTokenHash: found.sessionTokenHash,
		csrfTokenHash: found.csrfTokenHash,
		user: {
			id: found.user.id,
			email: found.user.email,
			role: found.user.role,
			isActive: found.user.isActive,
			createdAt: found.user.createdAt,
			updatedAt: found.user.updatedAt
		}
	};
}

/**
 * Revoke (delete) a session by its raw token.
 */
export async function revokeSessionByRawToken(rawToken: string): Promise<boolean> {
	if (!rawToken) return false;
	const tokenHash = sha256Hex(rawToken);

	const deleted = await db
		.delete(sessions)
		.where(eq(sessions.sessionTokenHash, tokenHash))
		.returning({ id: sessions.id });

	return deleted.length > 0;
}

/**
 * Revoke all sessions for a specific user ID.
 */
export async function revokeAllUserSessions(userId: string): Promise<number> {
	const deleted = await db
		.delete(sessions)
		.where(eq(sessions.userId, userId))
		.returning({ id: sessions.id });

	return deleted.length;
}

