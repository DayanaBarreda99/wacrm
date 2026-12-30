-- ============================================================
-- 076_leads_visits.sql
--
-- Real-estate lead data, protected ID numbers (DNI), visits, alerts
-- and the flow vocabulary the "Alonzo" bot needs.
--
--   * lead_profiles   what the customer is looking for, consent, credit
--                     result. Members read; writes go through the API.
--   * contact_dni     the encrypted DNI. NOT readable from the browser by
--                     anyone: only the server, which checks the role.
--   * dni_access_log  who opened a DNI and when. Admins read.
--   * visits          visit requests, "pending" until an advisor confirms.
--   * notifications   two more types.
--   * flows/flow_nodes  one more trigger and three more node types.
--
-- No existing row is changed. Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.lead_profiles (
  contact_id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  full_name TEXT,
  property_id UUID REFERENCES public.properties(id) ON DELETE SET NULL,
  looking_for TEXT,
  zone TEXT,
  budget TEXT,
  interest TEXT NOT NULL DEFAULT 'explorer',
  credit_status TEXT NOT NULL DEFAULT 'pending',
  consent_at TIMESTAMPTZ,
  consent_text TEXT,
  dni_last4 TEXT,
  dni_saved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT lead_profiles_contact_fkey FOREIGN KEY (contact_id, account_id)
    REFERENCES public.contacts(id, account_id) ON DELETE CASCADE,
  CONSTRAINT lead_profiles_interest_check
    CHECK (interest IN ('explorer', 'interested', 'priority')),
  CONSTRAINT lead_profiles_credit_check
    CHECK (credit_status IN ('pending', 'in_review', 'favorable', 'unfavorable')),
  CONSTRAINT lead_profiles_dni_last4_check CHECK (dni_last4 ~ '^[0-9]{4}$'),
  CONSTRAINT lead_profiles_dni_needs_consent CHECK (dni_last4 IS NULL OR consent_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_lead_profiles_account ON public.lead_profiles(account_id);

CREATE TABLE IF NOT EXISTS public.contact_dni (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL UNIQUE,
  dni_encrypted TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT contact_dni_contact_fkey FOREIGN KEY (contact_id, account_id)
    REFERENCES public.contacts(id, account_id) ON DELETE CASCADE,
  -- A plain number must never land here, whatever the code does.
  CONSTRAINT contact_dni_is_encrypted CHECK (char_length(dni_encrypted) > 32)
);

CREATE TABLE IF NOT EXISTS public.dni_access_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID,
  user_id UUID,
  action TEXT NOT NULL CHECK (action IN ('view', 'delete')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dni_access_log_account
  ON public.dni_access_log(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  property_id UUID REFERENCES public.properties(id) ON DELETE SET NULL,
  -- One request per bot run: a retry can never create a second visit.
  flow_run_id UUID UNIQUE REFERENCES public.flow_runs(id) ON DELETE SET NULL,
  requested_text TEXT NOT NULL CHECK (char_length(requested_text) BETWEEN 1 AND 300),
  scheduled_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'done', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT visits_contact_fkey FOREIGN KEY (contact_id, account_id)
    REFERENCES public.contacts(id, account_id) ON DELETE CASCADE,
  CONSTRAINT visits_confirmed_needs_date CHECK (status <> 'confirmed' OR scheduled_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_visits_account ON public.visits(account_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visits_contact ON public.visits(contact_id);

DROP TRIGGER IF EXISTS set_updated_at ON public.lead_profiles;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.lead_profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.visits;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.visits
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.lead_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_dni ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dni_access_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visits ENABLE ROW LEVEL SECURITY;

-- Default privileges (migration 064) hand every new table to
-- `authenticated`; take that back and grant only what the panel reads.
REVOKE ALL ON public.lead_profiles, public.contact_dni, public.dni_access_log, public.visits
  FROM anon, authenticated;
GRANT SELECT ON public.lead_profiles, public.dni_access_log, public.visits TO authenticated;
GRANT ALL ON public.lead_profiles, public.contact_dni, public.dni_access_log, public.visits
  TO service_role;

DROP POLICY IF EXISTS lead_profiles_select ON public.lead_profiles;
CREATE POLICY lead_profiles_select ON public.lead_profiles
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS visits_select ON public.visits;
CREATE POLICY visits_select ON public.visits
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS dni_access_log_select ON public.dni_access_log;
CREATE POLICY dni_access_log_select ON public.dni_access_log
  FOR SELECT USING (public.is_account_member(account_id, 'admin'));

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'visit_requested', 'human_requested'));

ALTER TABLE public.flows DROP CONSTRAINT IF EXISTS flows_trigger_type_check;
ALTER TABLE public.flows ADD CONSTRAINT flows_trigger_type_check
  CHECK (trigger_type IN ('keyword', 'first_inbound_message', 'any_message', 'manual'));

ALTER TABLE public.flow_nodes DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;
ALTER TABLE public.flow_nodes ADD CONSTRAINT flow_nodes_node_type_check
  CHECK (node_type IN (
    'start', 'send_buttons', 'send_list', 'send_message', 'send_media',
    'collect_input', 'condition', 'set_tag', 'handoff', 'http_fetch', 'end',
    'property_menu', 'send_property', 'lead_action'
  ));
