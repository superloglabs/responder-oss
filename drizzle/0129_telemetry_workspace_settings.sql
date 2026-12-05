CREATE TABLE "telemetry_workspace_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"spend_limit_cents" integer,
	"spend_notice_month" text,
	"spend_notice_thresholds" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"setup_dismissed_at" timestamp with time zone,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_workspace_settings_spend_limit_check" CHECK ("telemetry_workspace_settings"."spend_limit_cents" IS NULL OR "telemetry_workspace_settings"."spend_limit_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "telemetry_workspace_settings" ADD CONSTRAINT "telemetry_workspace_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_workspace_settings" ADD CONSTRAINT "telemetry_workspace_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telemetry_workspace_settings_spend_limit_idx" ON "telemetry_workspace_settings" USING btree ("organization_id") WHERE "telemetry_workspace_settings"."spend_limit_cents" IS NOT NULL;