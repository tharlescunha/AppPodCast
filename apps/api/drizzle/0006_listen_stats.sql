CREATE TABLE IF NOT EXISTS "listen_batches" (
	"batch_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "listen_stats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"day" date NOT NULL,
	"topic_id" uuid,
	"seconds" integer NOT NULL,
	CONSTRAINT "listen_stats_seconds_nonneg" CHECK ("listen_stats"."seconds" >= 0)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "listen_stats" ADD CONSTRAINT "listen_stats_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "listen_stats_day_topic_uq" ON "listen_stats" USING btree ("day","topic_id") WHERE "listen_stats"."topic_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "listen_stats_day_null_uq" ON "listen_stats" USING btree ("day") WHERE "listen_stats"."topic_id" is null;