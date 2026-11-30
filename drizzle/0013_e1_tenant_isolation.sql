-- E1 · Core Security Hardening: aislamiento multiempresa (aditivo).
-- No borra, renombra ni reconstruye tablas. Columnas nuevas nullable + backfill
-- inequívoco; lo ambiguo queda NULL (pendiente de reclamación por OWNER/ADMIN).
-- Sin triggers: se incorporarán en una migración aparte solo tras verificarlos en D1.
ALTER TABLE `devices` ADD `organization_id` text;
--> statement-breakpoint
ALTER TABLE `security_alerts` ADD `organization_id` text;
--> statement-breakpoint
ALTER TABLE `remediation_plans` ADD `organization_id` text;
--> statement-breakpoint
ALTER TABLE `trusted_applications` ADD `organization_id` text;
--> statement-breakpoint
ALTER TABLE `response_actions` ADD `organization_id` text;
--> statement-breakpoint
ALTER TABLE `incident_states` ADD `organization_id` text;
--> statement-breakpoint
CREATE INDEX `devices_org_idx` ON `devices` (`organization_id`,`status`);
--> statement-breakpoint
CREATE INDEX `security_alerts_org_idx` ON `security_alerts` (`organization_id`,`status`);
--> statement-breakpoint
CREATE INDEX `remediation_plans_org_idx` ON `remediation_plans` (`organization_id`);
--> statement-breakpoint
CREATE INDEX `trusted_applications_org_idx` ON `trusted_applications` (`organization_id`,`device_id`);
--> statement-breakpoint
CREATE INDEX `response_actions_org_idx` ON `response_actions` (`organization_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `incident_states_org_idx` ON `incident_states` (`organization_id`);
--> statement-breakpoint
CREATE TABLE `platform_roles` (
	`user_email` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL CHECK (`role` IN ('PLATFORM_OWNER','PLATFORM_SUPPORT')),
	`granted_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `platform_access_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`platform_actor_email` text NOT NULL,
	`scope` text DEFAULT 'read' NOT NULL CHECK (`scope` IN ('read')),
	`reason` text NOT NULL CHECK (length(`reason`) >= 20 AND length(`reason`) <= 500),
	`ticket` text,
	`status` text DEFAULT 'REQUESTED' NOT NULL CHECK (`status` IN ('REQUESTED','APPROVED','DENIED','REVOKED')),
	`approved_by` text,
	`approved_at` text,
	`expires_at` text,
	`revoked_by` text,
	`revoked_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CHECK (`approved_by` IS NULL OR `approved_by` <> `platform_actor_email`),
	CHECK (`status` <> 'APPROVED' OR (`approved_by` IS NOT NULL AND `approved_at` IS NOT NULL AND `expires_at` IS NOT NULL AND `expires_at` > `approved_at`))
);
--> statement-breakpoint
CREATE INDEX `platform_access_grants_org_idx` ON `platform_access_grants` (`organization_id`,`status`);
--> statement-breakpoint
CREATE INDEX `platform_access_grants_actor_idx` ON `platform_access_grants` (`platform_actor_email`,`status`);
--> statement-breakpoint
-- Compatibilidad: los ADMIN globales existentes pasan a PLATFORM_OWNER (rol de plataforma, sin acceso ordinario a datos de clientes).
INSERT INTO `platform_roles` (`user_email`, `role`, `granted_by`)
SELECT `email`, 'PLATFORM_OWNER', 'migration:0013' FROM `users` WHERE `role` = 'ADMIN' AND `status` = 'ACTIVE';
--> statement-breakpoint
UPDATE `devices` SET `organization_id` = (
  SELECT m.`organization_id` FROM `organization_members` m WHERE m.`user_email` = `devices`.`owner_email` AND m.`status` = 'ACTIVE'
) WHERE `organization_id` IS NULL AND (
  SELECT COUNT(*) FROM `organization_members` m WHERE m.`user_email` = `devices`.`owner_email` AND m.`status` = 'ACTIVE'
) = 1;
--> statement-breakpoint
UPDATE `security_alerts` SET `organization_id` = (SELECT d.`organization_id` FROM `devices` d WHERE d.`id` = `security_alerts`.`device_id`) WHERE `organization_id` IS NULL;
--> statement-breakpoint
UPDATE `remediation_plans` SET `organization_id` = (SELECT a.`organization_id` FROM `security_alerts` a WHERE a.`id` = `remediation_plans`.`alert_id`) WHERE `organization_id` IS NULL;
--> statement-breakpoint
UPDATE `trusted_applications` SET `organization_id` = (SELECT d.`organization_id` FROM `devices` d WHERE d.`id` = `trusted_applications`.`device_id`) WHERE `organization_id` IS NULL;
--> statement-breakpoint
UPDATE `incident_states` SET `organization_id` = (SELECT a.`organization_id` FROM `security_alerts` a WHERE a.`id` = `incident_states`.`incident_id`) WHERE `organization_id` IS NULL;
--> statement-breakpoint
UPDATE `incident_states` SET `organization_id` = (SELECT d.`organization_id` FROM `devices` d WHERE 'device:' || d.`id` = `incident_states`.`incident_id`) WHERE `organization_id` IS NULL AND `incident_id` LIKE 'device:%';
--> statement-breakpoint
UPDATE `response_actions` SET `organization_id` = (SELECT a.`organization_id` FROM `security_alerts` a WHERE a.`id` = `response_actions`.`incident_id`) WHERE `organization_id` IS NULL;
--> statement-breakpoint
UPDATE `response_actions` SET `organization_id` = (SELECT d.`organization_id` FROM `devices` d WHERE 'device:' || d.`id` = `response_actions`.`incident_id`) WHERE `organization_id` IS NULL AND `incident_id` LIKE 'device:%';
