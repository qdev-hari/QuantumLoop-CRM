ALTER TABLE "company_settings" ADD COLUMN "departments" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN "designations" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "alt_phone" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "home_address" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "department" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "designation" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "employment_type" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "docs_checked" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "docs_other" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "docs_checked_by" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "docs_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_docs_checked_by_users_id_fk" FOREIGN KEY ("docs_checked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employment_check" CHECK ("users"."employment_type" IS NULL OR "users"."employment_type" IN ('full_time', 'contract', 'temporary'));