ALTER TABLE "episodes" ADD COLUMN IF NOT EXISTS "favorite" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN IF NOT EXISTS "favorited_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "episodes_favorited_at_idx" ON "episodes" USING btree ("favorited_at") WHERE "episodes"."favorite";