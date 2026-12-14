CREATE TABLE `send_once_batches` (
	`id` text PRIMARY KEY,
	`original_text` text NOT NULL,
	`batch` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `send_once_batches_created` ON `send_once_batches` (`created_at`);