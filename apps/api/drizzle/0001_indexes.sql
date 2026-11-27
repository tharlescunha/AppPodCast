CREATE INDEX IF NOT EXISTS "episodes_topic_order_idx" ON "episodes" USING btree ("topic_id","order");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "episodes_created_at_idx" ON "episodes" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");