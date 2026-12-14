CREATE TABLE "telemetry_archives" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'awaiting_stack' NOT NULL,
	"region" text NOT NULL,
	"bucket" text NOT NULL,
	"prefix" text DEFAULT '' NOT NULL,
	"create_bucket" boolean DEFAULT false NOT NULL,
	"role_name" text NOT NULL,
	"account_id" text,
	"encrypted_external_id" text NOT NULL,
	"exported_through" timestamp with time zone,
	"hour_plan" jsonb,
	"last_exported_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"last_gap" text,
	"last_gap_at" timestamp with time zone,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"lease_token" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_archives_status_check" CHECK ("telemetry_archives"."status" IN ('awaiting_stack', 'checking', 'active', 'failed')),
	CONSTRAINT "telemetry_archives_prefix_check" CHECK ("telemetry_archives"."prefix" = '' OR (right("telemetry_archives"."prefix", 1) = '/' AND left("telemetry_archives"."prefix", 1) <> '/'))
);
--> statement-breakpoint
ALTER TABLE "telemetry_archives" ADD CONSTRAINT "telemetry_archives_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_archives" ADD CONSTRAINT "telemetry_archives_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_archives" ADD CONSTRAINT "telemetry_archives_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "telemetry_archives_bucket_prefix_idx" ON "telemetry_archives" USING btree ("bucket","prefix");--> statement-breakpoint
CREATE INDEX "telemetry_archives_due_idx" ON "telemetry_archives" USING btree ("status","exported_through");