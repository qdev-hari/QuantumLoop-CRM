ALTER TABLE "projects" DROP CONSTRAINT "projects_status_check";--> statement-breakpoint
ALTER TABLE "work_tasks" DROP CONSTRAINT "work_tasks_status_check";--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "closed_as" text;--> statement-breakpoint
ALTER TABLE "work_tasks" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_tasks" ADD COLUMN "closed_as" text;--> statement-breakpoint
UPDATE "work_tasks" SET "closed_as" = CASE "status" WHEN 'Complete' THEN 'won' WHEN 'Unsuccessful' THEN 'lost' WHEN 'Cancelled' THEN 'stopped' END, "completed_at" = coalesce("completed_at", "updated_at") WHERE "status" IN ('Complete', 'Unsuccessful', 'Cancelled');--> statement-breakpoint
UPDATE "work_tasks" SET "completed_at" = NULL WHERE "closed_as" IS NULL AND "completed_at" IS NOT NULL;--> statement-breakpoint
UPDATE "projects" SET "closed_as" = CASE "status" WHEN 'Completed' THEN 'won' WHEN 'Cancelled' THEN 'stopped' END WHERE "status" IN ('Completed', 'Cancelled');
