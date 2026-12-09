CREATE TABLE `group_roles` (
	`tenant_id` text(191) NOT NULL,
	`group_id` text(26) NOT NULL,
	`role_id` text(21) NOT NULL,
	`organization_id` text(191) DEFAULT '' NOT NULL,
	`created_at` text(35) NOT NULL,
	PRIMARY KEY(`tenant_id`, `group_id`, `role_id`, `organization_id`)
);
--> statement-breakpoint
CREATE INDEX `group_roles_role_fk` ON `group_roles` (`tenant_id`,`role_id`);--> statement-breakpoint
CREATE INDEX `group_roles_organization_fk` ON `group_roles` (`tenant_id`,`organization_id`);--> statement-breakpoint
CREATE TABLE `groups` (
	`tenant_id` text(191) NOT NULL,
	`id` text(26) NOT NULL,
	`type` text(16) NOT NULL,
	`connection_id` text(191) DEFAULT '' NOT NULL,
	`external_id` text(256),
	`name` text(128) NOT NULL,
	`description` text(255),
	`metadata` text(4096),
	`parent_id` text(26),
	`created_at` text(35) NOT NULL,
	`updated_at` text(35) NOT NULL,
	PRIMARY KEY(`tenant_id`, `id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `groups_connection_name_uq` ON `groups` (`tenant_id`,`connection_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `groups_external_id_uq` ON `groups` (`tenant_id`,`connection_id`,`external_id`);--> statement-breakpoint
CREATE TABLE `user_groups` (
	`tenant_id` text(191) NOT NULL,
	`user_id` text(191) NOT NULL,
	`group_id` text(26) NOT NULL,
	`created_at` text(35) NOT NULL,
	PRIMARY KEY(`tenant_id`, `user_id`, `group_id`)
);
--> statement-breakpoint
CREATE INDEX `user_groups_group_fk` ON `user_groups` (`tenant_id`,`group_id`);