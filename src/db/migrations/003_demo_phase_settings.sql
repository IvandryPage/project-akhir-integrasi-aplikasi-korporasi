CREATE TABLE platform.settings (
  name text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO platform.settings (name, value)
VALUES ('active-phase', '1')
ON CONFLICT (name) DO NOTHING;

CREATE VIEW app_settings AS
  SELECT name, value FROM platform.settings;
