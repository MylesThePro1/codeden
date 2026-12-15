CREATE TABLE `project_groups` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`group` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `project_groups_created` ON `project_groups` (`created_at`);