CREATE TABLE `project_group_memory_entries` (
	`id` text PRIMARY KEY,
	`group_id` text NOT NULL,
	`source_project_id` text,
	`state` text NOT NULL,
	`entry` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `group_sharing` text;--> statement-breakpoint
CREATE INDEX `project_group_memory_group` ON `project_group_memory_entries` (`group_id`,`state`);