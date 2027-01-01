CREATE INDEX `artifacts_session_created` ON `artifacts` (`session_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `artifacts_project_created` ON `artifacts` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `artifacts_created` ON `artifacts` (`created_at`);--> statement-breakpoint
CREATE INDEX `events_type_seq` ON `events` (`type`,`seq`);--> statement-breakpoint
CREATE INDEX `sessions_archived` ON `sessions` (`archived_at`,`id`);--> statement-breakpoint
CREATE INDEX `sessions_project_archived` ON `sessions` (`project_id`,`role`,`archived_at`,`id`);