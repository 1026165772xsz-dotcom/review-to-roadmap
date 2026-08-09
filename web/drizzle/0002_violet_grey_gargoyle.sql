CREATE TABLE `analysis_evaluations` (
	`run_id` text PRIMARY KEY NOT NULL,
	`app_name` text NOT NULL,
	`storefront` text NOT NULL,
	`model_provider` text NOT NULL,
	`model_name` text NOT NULL,
	`prompt_version` text NOT NULL,
	`raw_count` integer NOT NULL,
	`cleaned_count` integer NOT NULL,
	`duplicate_count` integer NOT NULL,
	`irrelevant_count` integer NOT NULL,
	`uncertain_count` integer NOT NULL,
	`finding_count` integer NOT NULL,
	`requirement_count` integer NOT NULL,
	`test_count` integer NOT NULL,
	`evidence_grounding_rate` integer NOT NULL,
	`requirement_trace_rate` integer NOT NULL,
	`test_coverage_rate` integer NOT NULL,
	`validation_passed` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `analysis_evaluations_created_at_idx` ON `analysis_evaluations` (`created_at`);--> statement-breakpoint
CREATE TABLE `artifact_feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`artifact_type` text NOT NULL,
	`artifact_id` text NOT NULL,
	`decision` text NOT NULL,
	`reason_code` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `artifact_feedback_run_id_idx` ON `artifact_feedback` (`run_id`);--> statement-breakpoint
CREATE INDEX `artifact_feedback_updated_at_idx` ON `artifact_feedback` (`updated_at`);--> statement-breakpoint
CREATE TABLE `follow_up_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`issue_label` text NOT NULL,
	`release_label` text NOT NULL,
	`baseline_from` text NOT NULL,
	`baseline_to` text NOT NULL,
	`followup_from` text NOT NULL,
	`followup_to` text NOT NULL,
	`baseline_mentions` integer DEFAULT 0 NOT NULL,
	`baseline_total` integer DEFAULT 0 NOT NULL,
	`followup_mentions` integer DEFAULT 0 NOT NULL,
	`followup_total` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `follow_up_plans_run_id_idx` ON `follow_up_plans` (`run_id`);--> statement-breakpoint
CREATE INDEX `follow_up_plans_updated_at_idx` ON `follow_up_plans` (`updated_at`);