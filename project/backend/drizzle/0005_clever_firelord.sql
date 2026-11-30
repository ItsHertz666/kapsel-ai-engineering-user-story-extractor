-- Phase 7: Enforce session-bound CSRF token hash (forward-only migration)
-- 1. Ensure csrf_token_hash column exists
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "csrf_token_hash" char(64);
--> statement-breakpoint
-- 2. Invalidate ALL existing sessions so every active session must reauthenticate with a valid CSRF hash
DELETE FROM "sessions";
--> statement-breakpoint
-- 3. Guard: verify zero NULL csrf_token_hash rows remain before enforcing NOT NULL
DO $$
DECLARE
	null_count integer;
BEGIN
	SELECT COUNT(*) INTO null_count FROM "sessions" WHERE "csrf_token_hash" IS NULL;
	IF null_count > 0 THEN
		RAISE EXCEPTION 'Migration aborted: % session row(s) still have NULL csrf_token_hash.', null_count;
	END IF;
END $$;
--> statement-breakpoint
-- 4. Enforce NOT NULL constraint on sessions.csrf_token_hash
ALTER TABLE "sessions" ALTER COLUMN "csrf_token_hash" SET NOT NULL;
