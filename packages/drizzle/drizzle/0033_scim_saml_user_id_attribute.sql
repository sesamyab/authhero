-- SCIM configurations of SAML connections were stored with user_id_attribute
-- `externalId`, the default for every strategy. The default for SAML is now
-- `userName`, which normally equals the NameID a login builds the user id from
-- (#1919). Move those configurations over, but only where certainly nobody has
-- been provisioned. All others keep their value.
--
-- The users of a connection can't be told apart reliably: they keep the name
-- it had when they were created, so after a rename they seem to belong to no
-- connection, or to another one that uses the old name now. And a user created
-- without an externalId has no row in scim_external_ids. So a configuration
-- only changes when its tenant has no SAML user at all.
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
  AND EXISTS (
    SELECT 1 FROM `connections` `c`
    WHERE `c`.`tenant_id` = `scim_configurations`.`tenant_id`
      AND `c`.`id` = `scim_configurations`.`connection_id`
      AND `c`.`strategy` = 'samlp'
  )
  AND NOT EXISTS (
    SELECT 1 FROM `users` `u`
    WHERE `u`.`user_id` >= 'samlp|' AND `u`.`user_id` < 'samlp}'
      AND +`u`.`tenant_id` = `scim_configurations`.`tenant_id`
  );
