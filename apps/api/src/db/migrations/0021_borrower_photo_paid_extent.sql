ALTER TABLE "borrowers" ADD COLUMN "photo" text;--> statement-breakpoint
ALTER TABLE "borrowers" ADD COLUMN "photo_mime" text;--> statement-breakpoint
ALTER TABLE "case_payments" ADD COLUMN "extent" text;--> statement-breakpoint
ALTER TABLE "case_payments" ADD CONSTRAINT "case_payments_extent_check" CHECK ("case_payments"."extent" IN ('full', 'partial'));