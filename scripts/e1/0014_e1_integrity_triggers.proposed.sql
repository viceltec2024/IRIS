-- PROPUESTA (no está en drizzle/ ni en el journal: Sites NO la aplica).
-- Se verifica en CI dentro del D1 de Miniflare (workerd) antes de decidir si
-- se convierte en drizzle/0014_e1_integrity_triggers.sql. BEGIN/END en mayúsculas.
CREATE TRIGGER `devices_org_immutable` BEFORE UPDATE OF `organization_id` ON `devices`
WHEN OLD.`organization_id` IS NOT NULL AND NEW.`organization_id` IS NOT OLD.`organization_id`
BEGIN SELECT RAISE(ABORT, 'organization_id_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `security_alerts_org_immutable` BEFORE UPDATE OF `organization_id` ON `security_alerts`
WHEN OLD.`organization_id` IS NOT NULL AND NEW.`organization_id` IS NOT OLD.`organization_id`
BEGIN SELECT RAISE(ABORT, 'organization_id_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER `security_alerts_org_matches_device` BEFORE INSERT ON `security_alerts`
WHEN NEW.`organization_id` IS NOT NULL AND NEW.`organization_id` IS NOT (SELECT d.`organization_id` FROM `devices` d WHERE d.`id` = NEW.`device_id`)
BEGIN SELECT RAISE(ABORT, 'alert_org_mismatch'); END;
--> statement-breakpoint
CREATE TRIGGER `platform_access_grants_no_delete` BEFORE DELETE ON `platform_access_grants`
BEGIN SELECT RAISE(ABORT, 'grants_are_append_only'); END;
