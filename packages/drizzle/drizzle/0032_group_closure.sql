CREATE TABLE `group_closure` (
	`tenant_id` text(191) NOT NULL,
	`ancestor_id` text(26) NOT NULL,
	`descendant_id` text(26) NOT NULL,
	`depth` integer NOT NULL,
	PRIMARY KEY(`tenant_id`, `ancestor_id`, `descendant_id`)
);
--> statement-breakpoint
CREATE INDEX `group_closure_descendant_idx` ON `group_closure` (`tenant_id`,`descendant_id`);--> statement-breakpoint
CREATE INDEX `groups_parent_idx` ON `groups` (`tenant_id`,`parent_id`,`id`);--> statement-breakpoint
-- Every group has a self-row (depth 0). Groups created before nesting are all
-- top-level (parent_id was always NULL), so the self-row is their whole closure.
INSERT OR IGNORE INTO `group_closure` (`tenant_id`, `ancestor_id`, `descendant_id`, `depth`) SELECT `tenant_id`, `id`, `id`, 0 FROM `groups`;