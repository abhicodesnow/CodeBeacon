-- Share links become opt-in: existing and new scans are private to their
-- owner until shared. IF NOT EXISTS keeps re-runs and patched databases safe.
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT false NOT NULL;
