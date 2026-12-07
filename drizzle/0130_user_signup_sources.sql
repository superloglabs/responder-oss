CREATE TABLE "user_signup_sources" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"entry" text NOT NULL,
	"entry_path" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_signup_sources" ADD CONSTRAINT "user_signup_sources_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;