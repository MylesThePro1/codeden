ALTER TABLE `provider_backoffs` ADD `model` text DEFAULT '' NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_provider_backoffs` (
	`provider` text NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`reason` text NOT NULL,
	`signin` integer DEFAULT false NOT NULL,
	`until` text NOT NULL,
	`login` text,
	`failed_at` text NOT NULL,
	CONSTRAINT `provider_backoffs_pk` PRIMARY KEY(`provider`, `model`)
);
--> statement-breakpoint
INSERT INTO `__new_provider_backoffs`(`provider`, `reason`, `signin`, `until`, `login`, `failed_at`) SELECT `provider`, `reason`, `signin`, `until`, `login`, `failed_at` FROM `provider_backoffs`;--> statement-breakpoint
DROP TABLE `provider_backoffs`;--> statement-breakpoint
ALTER TABLE `__new_provider_backoffs` RENAME TO `provider_backoffs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;