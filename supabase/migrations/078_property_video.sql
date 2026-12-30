-- ============================================================
-- 078_property_video.sql
--
-- An optional video per listing, kept in the same private bucket and
-- folder as its photo and PDF. A listing without one is still complete.
--
-- Only adds an empty column. No existing row is changed. Safe to re-run.
-- ============================================================

ALTER TABLE public.properties ADD COLUMN IF NOT EXISTS video_url TEXT;

ALTER TABLE public.properties DROP CONSTRAINT IF EXISTS properties_video_check;
ALTER TABLE public.properties ADD CONSTRAINT properties_video_check
  CHECK (starts_with(video_url, '/api/media/flow-media/account-' || account_id::TEXT || '/'));
