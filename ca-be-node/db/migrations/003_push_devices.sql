-- Phones of the admin app that get push notifications for WhatsApp replies
-- (PushService). Registered by the app at login through /devices/register.

CREATE TABLE push_devices (
  device_id   TEXT PRIMARY KEY,
  -- Firebase Cloud Messaging registration token
  token       TEXT NOT NULL UNIQUE,
  device_name TEXT,
  user_id     TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
