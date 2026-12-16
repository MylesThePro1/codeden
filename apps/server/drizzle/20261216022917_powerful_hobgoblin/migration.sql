ALTER TABLE `sessions` ADD `goal` text;--> statement-breakpoint
ALTER TABLE `usage_ledger` ADD `kind` text DEFAULT 'work' NOT NULL;