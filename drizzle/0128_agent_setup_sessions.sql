CREATE TABLE "agent_setup_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"poll_token_hash" text NOT NULL,
	"user_code" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"client_name" text,
	"organization_id" uuid,
	"approved_by" uuid,
	"approved_session_id" uuid,
	"ingest_key_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "agent_setup_sessions_status_check" CHECK ("agent_setup_sessions"."status" IN ('pending', 'approved', 'delivered', 'denied', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "scopes" text[];--> statement-breakpoint
ALTER TABLE "agent_setup_sessions" ADD CONSTRAINT "agent_setup_sessions_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_setup_sessions" ADD CONSTRAINT "agent_setup_sessions_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_setup_sessions" ADD CONSTRAINT "agent_setup_sessions_approved_session_id_session_id_fk" FOREIGN KEY ("approved_session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_setup_sessions" ADD CONSTRAINT "agent_setup_sessions_ingest_key_id_telemetry_ingest_keys_id_fk" FOREIGN KEY ("ingest_key_id") REFERENCES "public"."telemetry_ingest_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_setup_sessions_pending_idx" ON "agent_setup_sessions" USING btree ("expires_at") WHERE "agent_setup_sessions"."status" = 'pending';