CREATE TABLE "relay_managed_sandboxes" (
	"user_id" varchar(191),
	"sandbox_id" varchar(128),
	"provider_id" varchar(128) NOT NULL,
	"provider_kind" varchar(32) NOT NULL,
	"provider_label" text NOT NULL,
	"external_id" varchar(256),
	"environment_id" varchar(191),
	"project_id" varchar(191),
	"project_title" text,
	"repo_url" text,
	"branch" text,
	"thread_id" varchar(512),
	"status" varchar(32) NOT NULL,
	"endpoint_url" text,
	"spec_json" jsonb NOT NULL,
	"snapshot_id" varchar(256),
	"error_message" text,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL,
	"last_active_at" varchar(64),
	CONSTRAINT "relay_managed_sandboxes_pkey" PRIMARY KEY("user_id","sandbox_id")
);
--> statement-breakpoint
CREATE TABLE "relay_sandbox_providers" (
	"user_id" varchar(191),
	"provider_id" varchar(128),
	"kind" varchar(32) NOT NULL,
	"label" text NOT NULL,
	"config_json" jsonb NOT NULL,
	"encrypted_secret" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL,
	CONSTRAINT "relay_sandbox_providers_pkey" PRIMARY KEY("user_id","provider_id")
);
--> statement-breakpoint
CREATE INDEX "idx_relay_managed_sandboxes_user_provider" ON "relay_managed_sandboxes" ("user_id","provider_id","status");--> statement-breakpoint
CREATE INDEX "idx_relay_sandbox_providers_user" ON "relay_sandbox_providers" ("user_id");