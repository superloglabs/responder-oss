CREATE TABLE "email_notification_opt_outs" (
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_notification_opt_outs_organization_id_user_id_pk" PRIMARY KEY("organization_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "email_notification_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"alerts" boolean DEFAULT false NOT NULL,
	"error_issues" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"category" text NOT NULL,
	"event_key" text NOT NULL,
	"thread_key" text NOT NULL,
	"opens_thread" boolean NOT NULL,
	"content" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"recipients" integer,
	CONSTRAINT "notification_emails_event_key" UNIQUE("organization_id","event_key")
);
--> statement-breakpoint
ALTER TABLE "email_notification_opt_outs" ADD CONSTRAINT "email_notification_opt_outs_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_notification_opt_outs" ADD CONSTRAINT "email_notification_opt_outs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_notification_settings" ADD CONSTRAINT "email_notification_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_emails" ADD CONSTRAINT "notification_emails_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_emails_pending_idx" ON "notification_emails" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "notification_emails_thread_idx" ON "notification_emails" USING btree ("organization_id","thread_key");--> statement-breakpoint
CREATE INDEX "notification_emails_sent_idx" ON "notification_emails" USING btree ("organization_id","sent_at");--> statement-breakpoint
-- Workspaces made through Freebuff before this change get the emails too.
INSERT INTO "email_notification_settings" ("organization_id", "alerts", "error_issues") SELECT DISTINCT "organization_id", true, true FROM "freebuff_instant_setups" ON CONFLICT ("organization_id") DO NOTHING;
