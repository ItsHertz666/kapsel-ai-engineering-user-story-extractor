/**
 * Origin validation, dynamic CORS headers, and Rate limiting utilities.
 */

const DEFAULT_DEV_CORS_ALLOWLIST = 'http://localhost:5173,http://localhost:3000';

/**
 * Strictly normalize an HTTP/HTTPS origin string.
 * Rejects origins with paths, query strings, hashes, credentials, wildcards, or non-http(s) schemes.
 */
export function normalizeOrigin(raw: string | null | undefined): string | null {
	if (!raw || typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed === '*' || trimmed === 'null') return null;

	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return null;
		}
		if (parsed.username || parsed.password) {
			return null;
		}
		if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
			return null;
		}
		// Reject trailing slash on raw input (an Origin header never has a trailing slash)
		if (trimmed.endsWith('/')) {
			return null;
		}
		return parsed.origin;
	} catch {
		return null;
	}
}

/**
 * Parse and normalize the CORS_ALLOWLIST environment variable into an exact list of allowed origins.
 * In production (NODE_ENV=production), an empty CORS_ALLOWLIST fails closed (no origins allowed).
 */
export function getCorsAllowlist(): string[] {
	const configured = Bun.env.CORS_ALLOWLIST;
	const isProd = Bun.env.NODE_ENV === 'production';
	const raw = configured !== undefined ? configured : isProd ? '' : DEFAULT_DEV_CORS_ALLOWLIST;

	const normalized = new Set<string>();
	for (const entry of raw.split(',')) {
		const origin = normalizeOrigin(entry);
		if (origin) {
			normalized.add(origin);
		}
	}
	return Array.from(normalized);
}

/**
 * Validate that a request Origin header matches the explicit normalized allowlist.
 * Exact matching only — never substring, prefix, or suffix matching.
 * Missing Origin returns false by default for browser-facing endpoints.
 */
export function isOriginAllowed(origin: string | null): boolean {
	const normalized = normalizeOrigin(origin);
	if (!normalized) return false;
	const allowlist = getCorsAllowlist();
	return allowlist.includes(normalized);
}

/**
 * Build dynamic CORS response headers for an incoming Origin.
 * - Always includes Vary: Origin.
 * - Sets Access-Control-Allow-Origin and Access-Control-Allow-Credentials: true ONLY for allowed origins.
 * - Never emits wildcard '*' with credentials and never reflects disallowed origins.
 */
export function buildCorsHeaders(origin: string | null): Record<string, string> {
	const headers: Record<string, string> = {
		Vary: 'Origin'
	};

	const normalized = normalizeOrigin(origin);
	if (normalized && isOriginAllowed(normalized)) {
		headers['Access-Control-Allow-Origin'] = normalized;
		headers['Access-Control-Allow-Credentials'] = 'true';
		headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
		headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-CSRF-Token';
	}

	return headers;
}

/**
 * Simple in-memory rate limiter for single-process development.
 * Note: In production or clustered environments, this must be replaced with a distributed store (e.g. Redis).
 */
interface RateLimitRecord {
	count: number;
	resetAt: number;
}

const rateLimitStore = new Map<string, RateLimitRecord>();

export interface RateLimitOptions {
	maxRequests: number; // e.g. 10
	windowMs: number;    // e.g. 60000 (1 minute)
}

/**
 * Check if a client key (e.g. IP or IP+route) has exceeded the rate limit.
 * Returns { allowed: true } or { allowed: false, retryAfterSeconds }.
 */
export function checkRateLimit(
	key: string,
	options: RateLimitOptions = { maxRequests: 20, windowMs: 60 * 1000 }
): { allowed: boolean; retryAfterSeconds: number } {
	const now = Date.now();
	const existing = rateLimitStore.get(key);

	if (!existing || now > existing.resetAt) {
		rateLimitStore.set(key, {
			count: 1,
			resetAt: now + options.windowMs
		});
		return { allowed: true, retryAfterSeconds: 0 };
	}

	if (existing.count >= options.maxRequests) {
		const retryAfterSeconds = Math.ceil((existing.resetAt - now) / 1000);
		return { allowed: false, retryAfterSeconds };
	}

	existing.count += 1;
	return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Helper to reset rate limits (primarily used in tests).
 */
export function resetRateLimits(): void {
	rateLimitStore.clear();
}
