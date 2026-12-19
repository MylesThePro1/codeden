CREATE TABLE `decisions` (
	`id` text PRIMARY KEY,
	`scope_kind` text NOT NULL,
	`project_id` text,
	`topic` text NOT NULL,
	`topic_key` text NOT NULL,
	`body` text NOT NULL,
	`created_by` text DEFAULT 'owner' NOT NULL,
	`created_at` text NOT NULL,
	`supersedes_id` text,
	`status` text DEFAULT 'active' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `decisions_scope_status` ON `decisions` (`scope_kind`,`project_id`,`status`);--> statement-breakpoint
CREATE INDEX `decisions_topic` ON `decisions` (`scope_kind`,`project_id`,`topic_key`,`status`);