-- ============================================================
-- 079_lead_status.sql
--
-- Where each client stands, for the contact list and the report.
--
--   * status             moved by the bot, or by hand from the panel.
--   * status_manual      set by hand: only a new visit request moves it.
--   * lost_reason        why they aren't interested, when they said so.
--   * status_changed_at  when it last changed.
--   * awaiting_since     our first message the client hasn't answered.
--                        "No reply" is worked out from it on reading, so
--                        no scheduled job is needed.
--
-- Only adds columns to lead_profiles. No existing value is changed.
-- Safe to re-run.
-- ============================================================

ALTER TABLE public.lead_profiles
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS status_manual BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS lost_reason TEXT,
  ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS awaiting_since TIMESTAMPTZ;

ALTER TABLE public.lead_profiles DROP CONSTRAINT IF EXISTS lead_profiles_status_check;
ALTER TABLE public.lead_profiles ADD CONSTRAINT lead_profiles_status_check
  CHECK (status IN ('new', 'interested', 'visit_scheduled', 'not_interested', 'no_reply'));
