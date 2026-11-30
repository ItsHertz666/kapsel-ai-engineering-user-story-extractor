import type {
	LoginCredentials,
	RegisterCredentials,
	RegisterResponse,
	AuthResponse,
	LogoutResponse,
	CsrfTokenResponse,
	ApiErrorResponse
} from '$lib/types/auth';
import type {
	TranscriptListResponse,
	CreateTranscriptRequest,
	CreateTranscriptResponse,
	TranscriptDetailResponse,
	ProcessTranscriptResponse,
	UserStory,
	UpdateUserStoryRequest,
	UpdateUserStoryStatusRequest,
	AcceptanceCriteriaItemInput,
	ReplaceAcceptanceCriteriaResponse
} from '$lib/types/transcript';

/**
 * Standard API error class carrying HTTP status code and error details.
 */
export class ApiError extends Error {
	constructor(
		public status: number,
		message: string,
		public data?: unknown
	) {
		super(message);
		this.name = 'ApiError';
	}
}

export interface RequestOptions extends Omit<RequestInit, 'body'> {
	body?: unknown;
	/**
	 * Custom base URL (e.g. for server-side SvelteKit load functions).
	 * Defaults to empty string (relying on relative paths via Vite proxy or current origin).
	 */
	baseUrl?: string;
	/**
	 * Override automatic CSRF token attachment.
	 * Defaults to true for state-changing methods (POST, PUT, PATCH, DELETE) and false for GET/HEAD.
	 * Public unauthenticated endpoints (login, register) explicitly set this to false.
	 */
	requireCsrf?: boolean;
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Browser-only in-memory CSRF token cache.
 * Never persisted to localStorage, sessionStorage, or JS-accessible cookies.
 * Note: During SSR, this module never executes browser mutations (SSR uses src/lib/server/auth.ts).
 */
let inMemoryCsrfToken: string | null = null;
let inFlightCsrfPromise: Promise<string> | null = null;

function isBrowser(): boolean {
	return typeof window !== 'undefined';
}

async function fetchCsrfTokenDirect(): Promise<string> {
	// Direct GET /api/csrf-token with requireCsrf: false so it never recurses into mutation CSRF handling
	const data = await apiClient<CsrfTokenResponse>('/api/csrf-token', {
		method: 'GET',
		requireCsrf: false
	});

	if (!data || typeof data.csrf_token !== 'string' || data.csrf_token.trim().length === 0) {
		throw new ApiError(500, 'Token CSRF tidak valid dari server.');
	}

	if (isBrowser()) {
		inMemoryCsrfToken = data.csrf_token;
	}
	return data.csrf_token;
}

/**
 * In-memory CSRF token lifecycle manager for authenticated browser sessions.
 */
export const csrfManager = {
	getToken(): string | null {
		return isBrowser() ? inMemoryCsrfToken : null;
	},

	clearToken(): void {
		inMemoryCsrfToken = null;
		inFlightCsrfPromise = null;
	},

	async refreshToken(): Promise<string> {
		if (!isBrowser()) {
			throw new ApiError(500, 'CSRF token retrieval is only supported in the browser.');
		}
		if (inFlightCsrfPromise) {
			return inFlightCsrfPromise;
		}
		inMemoryCsrfToken = null;
		inFlightCsrfPromise = fetchCsrfTokenDirect().finally(() => {
			inFlightCsrfPromise = null;
		});
		return inFlightCsrfPromise;
	},

	async ensureToken(): Promise<string> {
		if (!isBrowser()) {
			throw new ApiError(500, 'CSRF token retrieval is only supported in the browser.');
		}
		if (inMemoryCsrfToken) {
			return inMemoryCsrfToken;
		}
		return this.refreshToken();
	}
};

/**
 * Core generic fetch wrapper.
 * - Defaults to credentials: 'include' for HttpOnly session cookies.
 * - Automatically attaches X-CSRF-Token on authenticated state-changing requests.
 * - Never attaches CSRF headers to GET or HEAD.
 * - Does NOT auto-retry failed mutations after CSRF 403 (prevents duplicate submissions / AI jobs).
 * - Clears in-memory CSRF token on 401 Unauthorized.
 */
export async function apiClient<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
	const { body, headers = {}, baseUrl = '', requireCsrf, ...customConfig } = options;

	const method = (customConfig.method || (body !== undefined ? 'POST' : 'GET')).toUpperCase();
	const isMutation = MUTATION_METHODS.has(method);
	const shouldAttachCsrf = requireCsrf !== undefined ? requireCsrf : isMutation;

	const resolvedHeaders: Record<string, string> = {
		Accept: 'application/json',
		...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
		...(headers as Record<string, string>)
	};

	if (shouldAttachCsrf) {
		const csrfToken = await csrfManager.ensureToken();
		resolvedHeaders['X-CSRF-Token'] = csrfToken;
	}

	const config: RequestInit = {
		method,
		credentials: 'include',
		...customConfig,
		headers: resolvedHeaders
	};

	if (body !== undefined) {
		config.body = typeof body === 'string' ? body : JSON.stringify(body);
	}

	const url = baseUrl ? `${baseUrl.replace(/\/$/, '')}/${endpoint.replace(/^\//, '')}` : endpoint;

	const response = await fetch(url, config);

	if (response.status === 401) {
		csrfManager.clearToken();
	}

	// Handle 204 No Content or empty bodies
	if (response.status === 204) {
		return undefined as unknown as T;
	}

	const contentType = response.headers.get('content-type');
	const isJson = contentType && contentType.includes('application/json');

	let responseData: unknown = null;
	const text = await response.text();
	if (text && text.trim().length > 0) {
		if (isJson) {
			try {
				responseData = JSON.parse(text);
			} catch {
				responseData = text;
			}
		} else {
			responseData = text;
		}
	}

	if (!response.ok) {
		let errorMessage = `HTTP error ${response.status}: ${response.statusText || 'Request failed'}`;

		if (responseData && typeof responseData === 'object' && 'error' in responseData) {
			errorMessage = (responseData as ApiErrorResponse).error;
		} else if (typeof responseData === 'string' && responseData.trim()) {
			errorMessage = responseData;
		}

		throw new ApiError(response.status, errorMessage, responseData);
	}

	return responseData as T;
}

/**
 * Dedicated Authentication API Service methods.
 */
export const authApi = {
	/**
	 * Register a new user account (public endpoint, protected by Origin + rate limiting).
	 */
	async register(
		credentials: RegisterCredentials,
		options?: RequestOptions
	): Promise<RegisterResponse> {
		return apiClient<RegisterResponse>('/api/auth/register', {
			method: 'POST',
			body: credentials,
			requireCsrf: false,
			...options
		});
	},

	/**
	 * Log in with existing credentials (public endpoint, sets HttpOnly session cookie).
	 */
	async login(credentials: LoginCredentials, options?: RequestOptions): Promise<AuthResponse> {
		return apiClient<AuthResponse>('/api/auth/login', {
			method: 'POST',
			body: credentials,
			requireCsrf: false,
			...options
		});
	},

	/**
	 * Log out of current session (authenticated mutation: sends X-CSRF-Token).
	 */
	async logout(options?: RequestOptions): Promise<LogoutResponse> {
		return apiClient<LogoutResponse>('/api/auth/logout', {
			method: 'POST',
			requireCsrf: true,
			...options
		});
	},

	/**
	 * Get current authenticated user profile.
	 */
	async getMe(options?: RequestOptions): Promise<AuthResponse> {
		return apiClient<AuthResponse>('/api/auth/me', {
			method: 'GET',
			requireCsrf: false,
			...options
		});
	},

	/**
	 * Retrieve the session-bound CSRF token.
	 */
	async getCsrfToken(): Promise<CsrfTokenResponse> {
		const token = await csrfManager.refreshToken();
		return { csrf_token: token };
	}
};

/**
 * Authenticated Transcript API Service methods.
 */
export const transcriptsApi = {
	async list(page = 1, limit = 20, options?: RequestOptions): Promise<TranscriptListResponse> {
		const params = new URLSearchParams({
			page: String(page),
			limit: String(limit)
		});
		return apiClient<TranscriptListResponse>(`/api/transcripts?${params.toString()}`, {
			method: 'GET',
			...options
		});
	},

	async create(
		payload: CreateTranscriptRequest,
		options?: RequestOptions
	): Promise<CreateTranscriptResponse> {
		return apiClient<CreateTranscriptResponse>('/api/transcripts', {
			method: 'POST',
			body: payload,
			...options
		});
	},

	async getById(id: number, options?: RequestOptions): Promise<TranscriptDetailResponse> {
		return apiClient<TranscriptDetailResponse>(`/api/transcripts/${id}`, {
			method: 'GET',
			...options
		});
	},

	async process(id: number, options?: RequestOptions): Promise<ProcessTranscriptResponse> {
		return apiClient<ProcessTranscriptResponse>(`/api/transcripts/${id}/process`, {
			method: 'POST',
			...options
		});
	}
};

/**
 * Authenticated User Story & Acceptance Criteria API Service methods.
 */
export const userStoriesApi = {
	async updateContent(
		id: number,
		payload: UpdateUserStoryRequest,
		options?: RequestOptions
	): Promise<UserStory> {
		return apiClient<UserStory>(`/api/user-stories/${id}`, {
			method: 'PATCH',
			body: payload,
			...options
		});
	},

	async updateStatus(
		id: number,
		payload: UpdateUserStoryStatusRequest,
		options?: RequestOptions
	): Promise<UserStory> {
		return apiClient<UserStory>(`/api/user-stories/${id}/status`, {
			method: 'PATCH',
			body: payload,
			...options
		});
	},

	async replaceAcceptanceCriteria(
		id: number,
		criteria: AcceptanceCriteriaItemInput[],
		options?: RequestOptions
	): Promise<ReplaceAcceptanceCriteriaResponse> {
		return apiClient<ReplaceAcceptanceCriteriaResponse>(
			`/api/user-stories/${id}/acceptance-criteria`,
			{
				method: 'PUT',
				body: { acceptance_criteria: criteria },
				...options
			}
		);
	}
};
