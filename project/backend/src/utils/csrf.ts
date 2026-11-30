import { createHmac, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from './auth';

export const CSRF_HEADER_NAME = 'x-csrf-token';

const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;

/**
 * Validate and return the 32-byte CSRF_MASTER_KEY from private environment configuration.
 * - Must be a 64-character hexadecimal string (32 bytes).
 * - Never falls back to a hardcoded development secret.
 * - Never logs or exposes the key value.
 */
export function getCsrfMasterKey(): Buffer {
	const raw = Bun.env.CSRF_MASTER_KEY?.trim();
	if (!raw) {
		throw new Error('CSRF_MASTER_KEY environment variable is missing');
	}
	if (!HEX_64_REGEX.test(raw)) {
		throw new Error('CSRF_MASTER_KEY must be a 64-character hexadecimal string (32 bytes)');
	}
	const keyBuffer = Buffer.from(raw, 'hex');
	if (keyBuffer.length !== 32) {
		throw new Error('CSRF_MASTER_KEY must decode to exactly 32 bytes');
	}
	return keyBuffer;
}

/**
 * Deterministically derive the raw session-bound CSRF token:
 *   rawCsrf = HMAC_SHA256(CSRF_MASTER_KEY, sessionId + ':' + sessionTokenHash)
 */
export function deriveRawCsrfToken(sessionId: string, sessionTokenHash: string): string {
	const masterKey = getCsrfMasterKey();
	return createHmac('sha256', masterKey)
		.update(`${sessionId}:${sessionTokenHash}`)
		.digest('hex');
}

/**
 * Hash a raw CSRF token with SHA-256 for storage in sessions.csrf_token_hash.
 */
export function hashCsrfToken(rawCsrfToken: string): string {
	return sha256Hex(rawCsrfToken);
}

/**
 * Constant-time verification of a client-provided raw CSRF token against the stored SHA-256 hash.
 * Fails closed on missing, null, or malformed inputs.
 */
export function verifyCsrfTokenHash(
	providedRawToken: string | null | undefined,
	storedHash: string | null | undefined
): boolean {
	if (!providedRawToken || typeof providedRawToken !== 'string') {
		return false;
	}
	if (!storedHash || typeof storedHash !== 'string') {
		return false;
	}

	const trimmedProvided = providedRawToken.trim();
	const trimmedStored = storedHash.trim();

	if (!HEX_64_REGEX.test(trimmedProvided) || !HEX_64_REGEX.test(trimmedStored)) {
		return false;
	}

	const computedHash = sha256Hex(trimmedProvided);
	const computedBuf = Buffer.from(computedHash, 'hex');
	const storedBuf = Buffer.from(trimmedStored, 'hex');

	if (computedBuf.length !== 32 || storedBuf.length !== 32) {
		return false;
	}

	return timingSafeEqual(computedBuf, storedBuf);
}
