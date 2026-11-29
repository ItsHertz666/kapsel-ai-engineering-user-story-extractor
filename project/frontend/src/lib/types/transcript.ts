/**
 * Transcript, User Story, and Acceptance Criteria Types matching actual backend contracts.
 */

export type TranscriptStatus = 'queued' | 'processing' | 'completed' | 'failed';
export type UserStoryStatus = 'draft' | 'edited' | 'approved' | 'rejected';

/**
 * Mirrors backend VALID_STATUS_TRANSITIONS in project/backend/src/index.ts
 */
export const VALID_USER_STORY_TRANSITIONS: Record<UserStoryStatus, readonly UserStoryStatus[]> = {
	draft: ['edited', 'approved', 'rejected'],
	edited: ['approved', 'rejected'],
	approved: ['edited', 'rejected'],
	rejected: ['edited', 'approved']
};

export interface TranscriptListItem {
	id: number;
	original_filename: string | null;
	status: TranscriptStatus | null;
	user_story_count: number;
	created_at: string | null;
	updated_at: string | null;
}

export interface PaginationMeta {
	page: number;
	limit: number;
	total: number;
	totalPages: number;
}

export interface TranscriptListResponse {
	items: TranscriptListItem[];
	pagination: PaginationMeta;
}

export interface CreateTranscriptRequest {
	raw_text: string;
	original_filename?: string | null;
}

export interface CreateTranscriptResponse {
	id: number;
	status: TranscriptStatus | null;
}

export interface AcceptanceCriterion {
	id: number;
	userStoryId: number;
	givenText: string;
	whenText: string;
	thenText: string;
	sortOrder: number | null;
	createdAt: string | null;
	updatedAt: string | null;
}

export interface UserStory {
	id: number;
	transcriptId: number;
	role: string;
	feature: string;
	benefit: string;
	status: UserStoryStatus | null;
	createdAt: string | null;
	updatedAt: string | null;
	acceptanceCriteria?: AcceptanceCriterion[];
}

export interface TranscriptDetailResponse {
	id: number;
	userId: string;
	originalFilename: string | null;
	rawText: string;
	status: TranscriptStatus | null;
	createdAt: string | null;
	updatedAt: string | null;
	userStories: UserStory[];
}

export interface ProcessTranscriptResponse {
	id: number;
	run_id: number;
	run_number: number;
	status: 'completed';
	user_stories_count: number;
	attempts_count: number;
	total_prompt_tokens: number | null;
	total_completion_tokens: number | null;
	total_tokens: number | null;
	estimated_cost_usd: number | null;
}

export interface UpdateUserStoryRequest {
	role?: string;
	feature?: string;
	benefit?: string;
}

export interface UpdateUserStoryStatusRequest {
	status: UserStoryStatus;
}

export interface AcceptanceCriteriaItemInput {
	given: string;
	when: string;
	then: string;
	sort_order: number;
}

export interface ReplaceAcceptanceCriteriaResponse {
	user_story_id: number;
	acceptance_criteria: AcceptanceCriterion[];
}
