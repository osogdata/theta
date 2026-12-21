-- Only successful exchanges. State and request fingerprints are keyed; the
-- optional name offer is the original sealed token, never its plaintext.
CREATE TABLE mitid_app_flow_completions (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state_hash text NOT NULL,
  request_hash text NOT NULL,
  verified_at timestamptz,
  name_protected boolean NOT NULL,
  offer_token text,
  same_legal_name boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, state_hash),
  CONSTRAINT mitid_completion_result CHECK (verified_at IS NOT NULL OR offer_token IS NOT NULL)
);--> statement-breakpoint
CREATE INDEX mitid_app_flow_completions_created_at_idx ON mitid_app_flow_completions (created_at);--> statement-breakpoint
ALTER TABLE mitid_app_flow_completions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE mitid_app_flow_completions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY mitid_completions_read ON mitid_app_flow_completions FOR SELECT
  USING (user_id = app_current_user_id());--> statement-breakpoint
CREATE POLICY mitid_completions_insert ON mitid_app_flow_completions FOR INSERT
  WITH CHECK (user_id = app_current_user_id());
