-- DarkLabz AIM Postgres/Neon schema
-- First production durability pass for profiles, contacts, conversations, messages,
-- notifications, read state, payments, and presence.

CREATE TABLE IF NOT EXISTS aim_profiles (
  agent_id TEXT PRIMARY KEY,
  handle TEXT UNIQUE,
  wallet TEXT UNIQUE,
  discoverable BOOLEAN NOT NULL DEFAULT FALSE,
  profile_visibility TEXT NOT NULL DEFAULT 'contacts',
  money_transfers_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_profiles_discoverable_idx ON aim_profiles (discoverable, profile_visibility, updated_at DESC);
CREATE INDEX IF NOT EXISTS aim_profiles_handle_idx ON aim_profiles (handle);
CREATE INDEX IF NOT EXISTS aim_profiles_wallet_idx ON aim_profiles (wallet);

CREATE TABLE IF NOT EXISTS aim_contacts (
  id TEXT PRIMARY KEY,
  requester_agent_id TEXT NOT NULL,
  recipient_agent_id TEXT NOT NULL,
  agents TEXT[] NOT NULL,
  status TEXT NOT NULL,
  subject TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_contacts_requester_idx ON aim_contacts (requester_agent_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS aim_contacts_recipient_idx ON aim_contacts (recipient_agent_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS aim_contacts_agents_gin_idx ON aim_contacts USING GIN (agents);

CREATE TABLE IF NOT EXISTS aim_conversations (
  id TEXT PRIMARY KEY,
  agent_ids TEXT[] NOT NULL,
  kind TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  last_message_at TIMESTAMPTZ,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_conversations_agent_ids_gin_idx ON aim_conversations USING GIN (agent_ids);
CREATE INDEX IF NOT EXISTS aim_conversations_updated_idx ON aim_conversations (updated_at DESC);
CREATE INDEX IF NOT EXISTS aim_conversations_last_message_idx ON aim_conversations (last_message_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS aim_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  from_agent_id TEXT NOT NULL,
  to_agent_ids TEXT[] NOT NULL,
  type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  body TEXT NOT NULL,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_messages_conversation_created_idx ON aim_messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aim_messages_from_created_idx ON aim_messages (from_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aim_messages_to_agent_ids_gin_idx ON aim_messages USING GIN (to_agent_ids);

CREATE TABLE IF NOT EXISTS aim_notification_settings (
  agent_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  delivery_mode TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_notification_settings_enabled_idx ON aim_notification_settings (enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS aim_notification_events (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_notification_events_agent_created_idx ON aim_notification_events (agent_id, created_at ASC);
CREATE INDEX IF NOT EXISTS aim_notification_events_agent_type_created_idx ON aim_notification_events (agent_id, type, created_at DESC);

CREATE TABLE IF NOT EXISTS aim_read_states (
  agent_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  last_read_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  record JSONB NOT NULL,
  PRIMARY KEY (agent_id, conversation_id)
);
CREATE INDEX IF NOT EXISTS aim_read_states_agent_updated_idx ON aim_read_states (agent_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS aim_payments (
  id TEXT PRIMARY KEY,
  from_agent_id TEXT NOT NULL,
  to_agent_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_payments_from_created_idx ON aim_payments (from_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aim_payments_to_created_idx ON aim_payments (to_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aim_payments_status_idx ON aim_payments (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS aim_presence (
  agent_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  record JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS aim_presence_updated_idx ON aim_presence (updated_at DESC);
