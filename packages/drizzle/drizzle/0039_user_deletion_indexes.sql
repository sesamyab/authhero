CREATE INDEX `passwords_tenant_user_idx` ON `passwords` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `codes_tenant_user_idx` ON `codes` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `scim_external_ids_tenant_user_idx` ON `scim_external_ids` (`tenant_id`,`user_id`);