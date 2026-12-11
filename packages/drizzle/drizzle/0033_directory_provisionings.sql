CREATE TABLE `directory_provisionings` (
	`tenant_id` text(191) NOT NULL,
	`connection_id` text(191) NOT NULL,
	`strategy` text(64) NOT NULL,
	`mapping` text NOT NULL,
	`synchronize_automatically` integer DEFAULT false NOT NULL,
	`synchronize_groups` text(16) DEFAULT 'off' NOT NULL,
	`settings` text,
	`created_at` text(35) NOT NULL,
	`updated_at` text(35) NOT NULL,
	`last_synchronization_at` text(35),
	`last_synchronization_status` text(16),
	`last_synchronization_error` text,
	`last_synchronization_result` text,
	`next_synchronization_at` text(35),
	`synchronization_id` text(64),
	`sync_state` text,
	`lease_token` text(64),
	`lease_expires_at` text(35),
	PRIMARY KEY(`tenant_id`, `connection_id`)
);
--> statement-breakpoint
CREATE TABLE `directory_synchronized_groups` (
	`tenant_id` text(191) NOT NULL,
	`connection_id` text(191) NOT NULL,
	`group_id` text(128) NOT NULL,
	`name` text(150),
	`email` text(254),
	`direct_members_count` integer,
	PRIMARY KEY(`tenant_id`, `connection_id`, `group_id`)
);
--> statement-breakpoint
ALTER TABLE `scim_external_ids` ADD `status` text(16);