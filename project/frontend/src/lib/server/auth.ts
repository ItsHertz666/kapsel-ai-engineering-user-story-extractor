import { env } from '$env/dynamic/private';
import type { User, UserRole } from '$lib/types/auth';

export type ServerSessionResult =
	| { status: 'authenticated'; user: User }
	| { status: 'unauthenticated' }
	| { status: 'config_error'; message: string }
	| { status: 'service_unavailable'; message: string };

interface ValidateSessionInput {
	request: Request;
}

const VALID_ROLES: ReadonlySet<UserRole> = new Set(['user', 'admin']);
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Resolve and validate the private BACKEND_URL environment variable.
 * Never falls back silently to a hardcoded host.
 */
function resolveBackendMeUrl(): string | null {
	const rawUrl = env.BACKEND_URL?.trim();
	if (!rawUrl) {
		return null;
	}

	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return null;
		}
		const base = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
		return `${base}/api/auth/me`;
	} catch {
		return null;
	}
}

/**
 * Strictly extract only the public User profile fields from a backend /api/auth/me payload.
 * Returns null if the response shape is invalid.
 */
function parsePublicUser(payload: unknown): User | null {
	if (!payload || typeof payload !== 'object' || !('user' in payload)) {
		return null;
	}

	const candidate = (payload as { user: unknown }).user;
	if (!candidate || typeof candidate !== 'object') {
		return null;
	}

	const record = candidate as Record<string, unknown>;
	if (
		typeof record.id !== 'string' ||
		record.id.length === 0 ||
		typeof record.email !== 'string' ||
		record.email.length === 0 ||
		typeof record.role !== 'string' ||
		!VALID_ROLES.has(record.role as UserRole) ||
		typeof record.isActive !== 'boolean' ||
		typeof record.createdAt !== 'string' ||
		record.createdAt.length === 0
	) {
		return null;
	}

	return {
		id: record.id,
		email: record.email,
		role: record.role as UserRole,
		isActive: record.isActive,
		createdAt: record.createdAt
	};
}

/**
 * Validate the current user session on the SvelteKit server via backend GET /api/auth/me.
 * - Uses private BACKEND_URL exclusively (no silent fallback).
 * - Forwards ONLY the Cookie header (when present) and Accept: application/json.
 * - Disables automatic redirects (redirect: 'manual') so cookies are never forwarded to another origin.
 * - Distinguishes 200 (authenticated), 401 (unauthenticated), config errors (500), and backend/network failures (503).
 */
export async function validateServerSession(
	event: ValidateSessionInput
): Promise<ServerSessionResult> {
	const targetUrl = resolveBackendMeUrl();
	if (!targetUrl) {
		return {
			status: 'config_error',
			message: 'Konfigurasi server tidak valid: BACKEND_URL belum dikonfigurasi dengan benar.'
		};
	}

	const headers: Record<string, string> = {
		Accept: 'application/json'
	};

	const cookieHeader = event.request.headers.get('cookie');
	if (cookieHeader) {
		headers.Cookie = cookieHeader;
	}

	let response: Response;
	try {
		response = await fetch(targetUrl, {
			method: 'GET',
			headers,
			redirect: 'manual',
			cache: 'no-store',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch {
		return {
			status: 'service_unavailable',
			message: 'Layanan autentikasi tidak dapat dijangkau. Silakan coba lagi.'
		};
	}

	if (response.status === 401) {
		return { status: 'unauthenticated' };
	}

	if (response.status === 200) {
		let payload: unknown;
		try {
			payload = await response.json();
		} catch {
			return {
				status: 'service_unavailable',
				message: 'Respons layanan autentikasi tidak valid.'
			};
		}

		const user = parsePublicUser(payload);
		if (!user) {
			return {
				status: 'service_unavailable',
				message: 'Format data sesi dari layanan autentikasi tidak valid.'
			};
		}

		return { status: 'authenticated', user };
	}

	return {
		status: 'service_unavailable',
		message: 'Layanan autentikasi sedang mengalami gangguan. Silakan coba lagi.'
	};
}
