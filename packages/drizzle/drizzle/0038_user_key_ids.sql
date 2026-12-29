ALTER TABLE `user_keys` ADD `key_id` text(64);--> statement-breakpoint
CREATE UNIQUE INDEX `user_keys_key_id_uq` ON `user_keys` (`tenant_id`,`key_id`);