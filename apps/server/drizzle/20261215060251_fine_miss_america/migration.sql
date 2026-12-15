CREATE TABLE `memory_entries` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`state` text NOT NULL,
	`source_session_id` text NOT NULL,
	`source_turn_ids` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text,
	`data_policy` text NOT NULL,
	`input_chars` integer DEFAULT 0 NOT NULL,
	`output_chars` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`decided_at` text
);
--> statement-breakpoint
CREATE INDEX `memory_project_state` ON `memory_entries` (`project_id`,`state`);--> statement-breakpoint
CREATE INDEX `memory_created` ON `memory_entries` (`created_at`);