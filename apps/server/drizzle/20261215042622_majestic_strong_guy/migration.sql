CREATE TABLE `app_test_runs` (
	`id` text PRIMARY KEY,
	`session_id` text,
	`project_id` text,
	`state` text NOT NULL,
	`run` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text
);
--> statement-breakpoint
CREATE INDEX `app_test_runs_session` ON `app_test_runs` (`session_id`,`started_at`);