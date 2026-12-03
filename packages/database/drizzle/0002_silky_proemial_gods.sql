-- Brings every existing "snippets" table to the current schema. It is written
-- to be safe whichever way the table was created before:
--   * by migrations 0000/0001 (user_id uuid, bug_probability real, no extra columns),
--   * by `drizzle-kit push` from the old schema (user_id text, bug_probability integer),
--   * or already patched at runtime by the web app's former auto-ALTER code.
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "maintainability_index" real;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "cyclomatic_complexity" integer;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "time_complexity" text;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "space_complexity" text;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "warnings" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "functions" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "diagnostics" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "risk_breakdown" jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ADD COLUMN IF NOT EXISTS "ai_review" text;--> statement-breakpoint
ALTER TABLE "snippets" ALTER COLUMN "warnings" SET DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ALTER COLUMN "functions" SET DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ALTER COLUMN "diagnostics" SET DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "snippets" ALTER COLUMN "user_id" SET DATA TYPE uuid USING "user_id"::uuid;--> statement-breakpoint
ALTER TABLE "snippets" ALTER COLUMN "bug_probability" SET DATA TYPE real USING "bug_probability"::real;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "snippets_user_id_created_at_idx" ON "snippets" ("user_id","created_at");
