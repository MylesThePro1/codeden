CREATE TABLE `tech_debt_findings` (
	`project_id` text NOT NULL,
	`source` text NOT NULL,
	`external_id` text NOT NULL,
	`severity` text NOT NULL,
	`title` text NOT NULL,
	`detail` text NOT NULL,
	`path` text,
	`line` integer,
	`issue_number` integer,
	`url` text,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `tech_debt_findings_pk` PRIMARY KEY(`project_id`, `source`, `external_id`)
);
