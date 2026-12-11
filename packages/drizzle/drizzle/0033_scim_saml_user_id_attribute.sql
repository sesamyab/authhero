-- SCIM configurations of SAML connections were stored with user_id_attribute
-- `externalId`, the default for every strategy. The default for SAML is now
-- `userName`, which normally equals the NameID a login builds the user id from
-- (#1919). Move those configurations over, but only where nobody has been
-- provisioned yet. All others keep their value.
--
-- Nothing marks a user as provisioned: scim_external_ids has no row for a user
-- created without an externalId. So a configuration is left alone when:
--
--   1. scim_external_ids maps an existing user to the connection, or
--   2. the tenant has a `samlp|` user that doesn't belong to one of its other
--      connections. That is a user of this connection, or one whose connection
--      was renamed or deleted and that could have been this one, since users
--      keep the connection name they were created with.
--
-- Every user SCIM or a login creates on a SAML connection has an id starting
-- with `samlp|`, so the second check reads only that range of the users primary
-- key. The range is `samlp|` up to `samlp}`, the next character, rather than a
-- LIKE, which SQLite can't answer from the index. The unary `+` keeps the
-- planner from scanning a whole tenant through a tenant_id index instead.
UPDATE `scim_configurations`
SET
  `user_id_attribute` = 'userName',
  `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE `user_id_attribute` = 'externalId'
  AND EXISTS (
    SELECT 1 FROM `connections` `c`
    WHERE `c`.`tenant_id` = `scim_configurations`.`tenant_id`
      AND `c`.`id` = `scim_configurations`.`connection_id`
      AND `c`.`strategy` = 'samlp'
  )
  AND NOT EXISTS (
    SELECT 1 FROM `scim_external_ids` `e`
    JOIN `users` `m`
      ON `m`.`tenant_id` = `e`.`tenant_id` AND `m`.`user_id` = `e`.`user_id`
    WHERE `e`.`tenant_id` = `scim_configurations`.`tenant_id`
      AND `e`.`connection_id` = `scim_configurations`.`connection_id`
  )
  AND NOT EXISTS (
    SELECT 1 FROM `users` `u`
    WHERE `u`.`user_id` >= 'samlp|' AND `u`.`user_id` < 'samlp}'
      AND +`u`.`tenant_id` = `scim_configurations`.`tenant_id`
      AND NOT EXISTS (
        SELECT 1 FROM `connections` `o`
        WHERE `o`.`tenant_id` = `u`.`tenant_id`
          AND `o`.`name` = `u`.`connection`
          AND `o`.`id` <> `scim_configurations`.`connection_id`
      )
  );
