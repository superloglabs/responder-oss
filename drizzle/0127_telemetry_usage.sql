CREATE TABLE "telemetry_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"signal" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"reported_bytes" bigint DEFAULT 0 NOT NULL,
	"reporting_bytes" bigint,
	"reporting_started_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "telemetry_usage" ADD CONSTRAINT "telemetry_usage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "telemetry_usage_organization_signal_hour_idx" ON "telemetry_usage" USING btree ("organization_id","signal","hour");--> statement-breakpoint
CREATE INDEX "telemetry_usage_unreported_idx" ON "telemetry_usage" USING btree ("updated_at") WHERE "telemetry_usage"."bytes" > "telemetry_usage"."reported_bytes";