CREATE INDEX `items_turn` ON `items` (`session_id`,`thread_id`,`turn_id`);--> statement-breakpoint
CREATE INDEX `turns_thread` ON `turns` (`session_id`,`thread_id`,`started_at`);