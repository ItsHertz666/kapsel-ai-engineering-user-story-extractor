import { getContext, setContext } from 'svelte';
import { authApi, ApiError, csrfManager } from '$lib/api/client';
import type { User, LoginCredentials } from '$lib/types/auth';

const AUTH_STORE_CONTEXT_KEY = Symbol('kapsel_auth_store');

export interface AuthStoreOptions {
	initialUser?: User | null;
	initialized?: boolean;
}

/**
 * Reactive Authentication State class using Svelte 5 Runes.
 * Designed to be instantiated per-request / per-layout tree to guarantee SSR state isolation.
 */
export class AuthStore {
	private _user = $state<User | null>(null);
	private _error = $state<string | null>(null);
	private _isInitialized = $state<boolean>(false);

	// Operation sequence counter: guarantees older requests cannot overwrite newer state
	private _currentOpId = 0;

	// In-flight operation counters to maintain deterministic loading status
	private _activeOpsCount = $state<number>(0);

	// In-flight promise cache to deduplicate simultaneous initialization calls
	private _initPromise: Promise<void> | null = null;

	constructor(options: AuthStoreOptions = {}) {
		if (options.initialUser !== undefined) {
			this._user = options.initialUser;
		}
		if (options.initialized !== undefined) {
			this._isInitialized = options.initialized;
		}
	}

	/**
	 * Current authenticated user profile or null.
	 */
	get user(): User | null {
		return this._user;
	}

	/**
	 * Derived reactive property: true if a user profile is currently loaded.
	 */
	get isAuthenticated(): boolean {
		return this._user !== null;
	}

	/**
	 * Reactive indicator: true whenever any auth operation (initialize, login, logout) is in-flight.
	 */
	get isLoading(): boolean {
		return this._activeOpsCount > 0;
	}

	/**
	 * Current auth error message or null.
	 */
	get error(): string | null {
		return this._error;
	}

	/**
	 * Whether a successful or 401 unauthenticated session check has completed.
	 * False if initialization has never completed or encountered a network/server error.
	 */
	get isInitialized(): boolean {
		return this._isInitialized;
	}

	/**
	 * Restore session state from the backend via GET /api/auth/me.
	 * - Idempotent if already initialized (unless force: true).
	 * - Deduplicates concurrent in-flight requests.
	 * - Differentiates HTTP 401 (not logged in) from network/5xx errors (preserves retry capability).
	 * - Uses operation sequencing to prevent race conditions with login/logout.
	 */
	async initialize(force = false): Promise<void> {
		if (this._isInitialized && !force) {
			return;
		}

		if (this._initPromise) {
			return this._initPromise;
		}

		const opId = ++this._currentOpId;
		this._activeOpsCount++;
		this._error = null;

		this._initPromise = (async () => {
			try {
				const response = await authApi.getMe();
				// Only commit if this operation is still the latest
				if (opId === this._currentOpId) {
					this._user = response.user;
					this._error = null;
					this._isInitialized = true;
				}
			} catch (err) {
				if (err instanceof ApiError && err.status === 401) {
					// Expected clean unauthenticated state
					if (opId === this._currentOpId) {
						this._user = null;
						this._error = null;
						this._isInitialized = true;
					}
				} else {
					// Network or 5xx server failure: do NOT mark as initialized or unauthenticated
					// This preserves the ability to retry on subsequent actions without force
					if (opId === this._currentOpId) {
						const message = err instanceof Error ? err.message : 'Failed to restore session';
						this._error = message;
						// _isInitialized remains false so caller can retry
					}
				}
			} finally {
				this._activeOpsCount = Math.max(0, this._activeOpsCount - 1);
				this._initPromise = null;
			}
		})();

		return this._initPromise;
	}

	/**
	 * Log in with user credentials via POST /api/auth/login.
	 * - Increments operation sequence to supersede any ongoing initialize.
	 * - Updates public user profile upon 200 OK.
	 * - Leaves navigation/redirects to the caller.
	 */
	async login(credentials: LoginCredentials): Promise<User> {
		const opId = ++this._currentOpId;
		this._activeOpsCount++;
		this._error = null;

		try {
			const response = await authApi.login(credentials);
			if (opId === this._currentOpId) {
				this._user = response.user;
				this._error = null;
				this._isInitialized = true;
				// Eagerly retrieve a fresh session-bound CSRF token in memory after login
				await csrfManager.refreshToken().catch(() => {
					// If retrieval fails here, subsequent mutations will attempt ensureToken() and fail closed
				});
			}
			return response.user;
		} catch (err) {
			if (opId === this._currentOpId) {
				const message = err instanceof Error ? err.message : 'Login failed';
				this._error = message;
			}
			throw err;
		} finally {
			this._activeOpsCount = Math.max(0, this._activeOpsCount - 1);
		}
	}

	/**
	 * Log out of current session via POST /api/auth/logout.
	 * - Increments operation sequence to supersede earlier operations.
	 * - Clears local user state immediately and deterministically.
	 * - Re-throws server failure so caller can display feedback if desired.
	 */
	async logout(): Promise<void> {
		const opId = ++this._currentOpId;
		this._activeOpsCount++;
		this._error = null;

		try {
			await authApi.logout();
		} catch (err) {
			if (opId === this._currentOpId) {
				const message = err instanceof Error ? err.message : 'Logout request failed';
				this._error = message;
			}
			throw err;
		} finally {
			// Always clear user profile and in-memory CSRF token locally
			if (opId === this._currentOpId) {
				this._user = null;
				this._isInitialized = true;
				csrfManager.clearToken();
			}
			this._activeOpsCount = Math.max(0, this._activeOpsCount - 1);
		}
	}

	/**
	 * Synchronize store state with server-validated session data (e.g. from +layout.server.ts).
	 * Ignored while a client-side auth mutation is in-flight to prevent race conditions.
	 */
	syncFromServer(user: User | null): void {
		if (this._activeOpsCount > 0) {
			return;
		}
		this._user = user;
		this._error = null;
		this._isInitialized = true;
		if (!user) {
			csrfManager.clearToken();
		}
	}

	/**
	 * Manually reset the error state.
	 */
	clearError(): void {
		this._error = null;
	}
}

/**
 * Factory function to create a new isolated AuthStore instance.
 */
export function createAuthStore(options?: AuthStoreOptions): AuthStore {
	return new AuthStore(options);
}

/**
 * Set the AuthStore instance in the Svelte component tree context.
 * Typically called in the root layout (+layout.svelte).
 */
export function setAuthContext(store: AuthStore = createAuthStore()): AuthStore {
	return setContext(AUTH_STORE_CONTEXT_KEY, store);
}

/**
 * Get the AuthStore instance from the Svelte component tree context.
 * Throws a helpful error if called outside a context hierarchy with an AuthStore.
 */
export function getAuthContext(): AuthStore {
	const store = getContext<AuthStore>(AUTH_STORE_CONTEXT_KEY);
	if (!store) {
		throw new Error(
			'getAuthContext() must be called within a component hierarchy where setAuthContext() has been called (e.g. root +layout.svelte).'
		);
	}
	return store;
}
