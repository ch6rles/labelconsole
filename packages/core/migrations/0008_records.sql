CREATE TABLE "record_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.actor', true), ''),
	"source" text NOT NULL,
	"status" text DEFAULT 'logged' NOT NULL,
	"kind" text DEFAULT 'expense' NOT NULL,
	"date" date,
	"payee" text,
	"description" text,
	"amount_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"tax_cents" integer,
	"fee_cents" integer,
	"category" text,
	"payment_method" text,
	"reference" text,
	"notes" text,
	"file_id" uuid,
	"external_id" text,
	"contact_id" uuid,
	"counterparty_email" text,
	"read_out" jsonb,
	"error" text,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "record_sync" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.actor', true), ''),
	"synced_through" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"last_added" integer DEFAULT 0 NOT NULL,
	"include_incoming" boolean DEFAULT true NOT NULL,
	"auto_sync" boolean DEFAULT true NOT NULL,
	"start_from" date
);
--> statement-breakpoint
CREATE INDEX "record_entries_date_idx" ON "record_entries" USING btree ("org_id","date");--> statement-breakpoint
CREATE INDEX "record_entries_status_idx" ON "record_entries" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "record_entries_external_idx" ON "record_entries" USING btree ("org_id","source","external_id") WHERE "record_entries"."external_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "record_sync_org_idx" ON "record_sync" USING btree ("org_id");