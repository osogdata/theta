CREATE TABLE site_settings (
  singleton boolean PRIMARY KEY DEFAULT true CONSTRAINT site_settings_singleton CHECK (singleton),
  search_provider text NOT NULL DEFAULT 'legacy' CONSTRAINT site_settings_provider CHECK (search_provider IN ('legacy', 'shadow', 'corpus'))
);--> statement-breakpoint
INSERT INTO site_settings DEFAULT VALUES;--> statement-breakpoint
REVOKE ALL ON site_settings FROM PUBLIC, theta_app;--> statement-breakpoint
GRANT SELECT (search_provider), UPDATE (search_provider) ON site_settings TO theta_app;--> statement-breakpoint
ALTER TABLE site_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE site_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Anonymous searches also need the provider, but only unlocked site admins can change it.
CREATE POLICY settings_read ON site_settings FOR SELECT TO theta_app USING (true);--> statement-breakpoint
CREATE POLICY settings_write ON site_settings FOR UPDATE TO theta_app
  USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
