CREATE TABLE `tech_debt_findings` (
	`project_id` text NOT NULL,
	`source` text NOT NULL,
	`source_ref` text NOT NULL,
	`external_id` text NOT NULL,
	`finding` text NOT NULL,
	`imported_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `tech_debt_findings_pk` PRIMARY KEY(`project_id`, `source`, `source_ref`, `external_id`)
);
