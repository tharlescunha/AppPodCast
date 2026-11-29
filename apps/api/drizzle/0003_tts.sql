CREATE TABLE IF NOT EXISTS "tts_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"episode_id" uuid NOT NULL,
	"voice" text NOT NULL,
	"text" text NOT NULL,
	"total_chunks" integer DEFAULT 0 NOT NULL,
	"done_chunks" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_jobs_episode_id_unique" UNIQUE("episode_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tts_jobs_status_idx" ON "tts_jobs" USING btree ("status","created_at");