CREATE TABLE IF NOT EXISTS "feed_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"token" text,
	"token_created_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feed_settings_single_row" CHECK ("feed_settings"."id" = 1)
);
