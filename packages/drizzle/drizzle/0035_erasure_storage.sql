CREATE TABLE `erasure_steps` (
	`tenant_id` text(191) NOT NULL,
	`operation_id` text(128) NOT NULL,
	`step` text(64) NOT NULL,
	`done_at` text(35),
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text(35),
	`last_error_code` text(64),
	PRIMARY KEY(`tenant_id`, `operation_id`, `step`)
);
--> statement-breakpoint
CREATE INDEX `erasure_steps_due_idx` ON `erasure_steps` (`tenant_id`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `tenant_generations` (
	`tenant_id` text(191) PRIMARY KEY NOT NULL,
	`traffic_generation` integer NOT NULL,
	`updated_at` text(35) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tombstones` (
	`tenant_id` text(191) NOT NULL,
	`kind` text(32) NOT NULL,
	`entity_id` text(128) NOT NULL,
	`operation_id` text(128) NOT NULL,
	`journal_seq` integer NOT NULL,
	`decided_at` text(35) NOT NULL,
	PRIMARY KEY(`tenant_id`, `kind`, `entity_id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tombstones_operation_uq` ON `tombstones` (`tenant_id`,`operation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tombstones_journal_seq_uq` ON `tombstones` (`tenant_id`,`journal_seq`);--> statement-breakpoint
CREATE TABLE `user_keys` (
	`tenant_id` text(191) NOT NULL,
	`subject_id` text(64) NOT NULL,
	`purpose` text(64) NOT NULL,
	`key_version` integer NOT NULL,
	`wrapped_dek` text NOT NULL,
	`kek_id` text(128) NOT NULL,
	`created_at` text(35) NOT NULL,
	PRIMARY KEY(`tenant_id`, `subject_id`, `purpose`, `key_version`)
);
--> statement-breakpoint
CREATE TABLE `user_subjects` (
	`tenant_id` text(191) NOT NULL,
	`subject_id` text(64) NOT NULL,
	`user_id` text(255),
	`status` text(16) DEFAULT 'active' NOT NULL,
	`auth_generation` integer DEFAULT 1 NOT NULL,
	`link_revision` integer DEFAULT 0 NOT NULL,
	`created_at` text(35) NOT NULL,
	`updated_at` text(35) NOT NULL,
	PRIMARY KEY(`tenant_id`, `subject_id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_subjects_user_uq` ON `user_subjects` (`tenant_id`,`user_id`);