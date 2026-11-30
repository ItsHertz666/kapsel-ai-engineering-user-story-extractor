/**
 * Authentication & User Profile Types for Kapsel AI Engineering.
 * Matches backend contracts without exposing backend-only secrets (e.g. passwordHash, sessionTokenHash).
 */

export type UserRole = 'user' | 'admin';

export interface User {
	id: string;
	email: string;
	role: UserRole;
	isActive: boolean;
	createdAt: string;
}

export interface LoginCredentials {
	email: string;
	password: string;
}

export interface RegisterCredentials {
	email: string;
	password: string;
}

/**
 * Contract for POST /api/auth/register (returns User directly with 201 Created)
 */
export type RegisterResponse = User;

/**
 * Contract for POST /api/auth/login and GET /api/auth/me (returns { user: User } with 200 OK)
 */
export interface AuthResponse {
	user: User;
}

/**
 * Contract for POST /api/auth/logout (returns { message: string } with 200 OK)
 */
export interface LogoutResponse {
	message: string;
}

/**
 * Contract for GET /api/csrf-token (returns { csrf_token: string } with 200 OK)
 */
export interface CsrfTokenResponse {
	csrf_token: string;
}

/**
 * Standard API error structure from backend
 */
export interface ApiErrorResponse {
	error: string;
}
