-- SCIM configurations of SAML connections were stored with user_id_attribute
-- `externalId`, the default for every strategy. The default for SAML is now
-- `userName`, which normally equals the NameID a login builds the user id from
-- (#1919). Move those configurations over, but only where nobody has been
-- provisioned yet. All others keep their value.
--
-- "Nobody" means the connection has no user at all. scim_external_ids alone
-- can't tell, because a user provisioned without an externalId has no row
-- there. It is checked too, since its rows follow the connection id and so
-- survive a renamed connection.
--
-- Every user SCIM or a login creates on a SAML connection has an id starting
-- with `samlp|`, so the check reads only that range of the users primary key.
-- The range is `samlp|` up to `samlp}`, the next character, rather than a LIKE,
-- which SQLite can't answer from the index. The unary `+` keeps the planner
-- from scanning a whole tenant through a tenant_id index instead.
UPDATE `scim_configurations`
SET
  `user_id_attribute` = 'userName',
  `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE `user_id_attribute` = 'externalId'
  AND NOT EXISTS (
    SELECT 1 FROM `scim_external_ids` `e`
    WHERE `e`.`tenant_id` = `scim_configurations`.`tenant_id`
      AND `e`.`connection_id` = `scim_configurations`.`connection_id`
  )
  AND EXISTS (
    SELECT 1 FROM `connections` `c`
    WHERE `c`.`tenant_id` = `scim_configurations`.`tenant_id`
      AND `c`.`id` = `scim_configurations`.`connection_id`
      AND `c`.`strategy` = 'samlp'
      AND NOT EXISTS (
        SELECT 1 FROM `users` `u`
        WHERE `u`.`user_id` >= 'samlp|' AND `u`.`user_id` < 'samlp}'
          AND +`u`.`tenant_id` = `c`.`tenant_id`
          AND `u`.`connection` = `c`.`name`
      )
  );
