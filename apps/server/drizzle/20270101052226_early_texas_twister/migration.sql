CREATE INDEX `items_kind_status` ON `items` (`kind`,`status`);--> statement-breakpoint
CREATE INDEX `items_session_turn_position` ON `items` (`session_id`,`turn_id`,`position`,`id`);