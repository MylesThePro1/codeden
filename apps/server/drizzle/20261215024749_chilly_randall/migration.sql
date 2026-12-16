CREATE TABLE `model_health` (
	`provider` text NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`state` text NOT NULL,
	`benched_until` text,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`last_failure_at` text,
	`last_probe_at` text,
	`last_probe_ok` integer,
	`reason` text DEFAULT '' NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `model_health_pk` PRIMARY KEY(`provider`, `model`)
);
