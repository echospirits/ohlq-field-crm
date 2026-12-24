-- A single latest snapshot. Rehearsal and a connector-driven TST install can
-- precede migration deployment. All statements are safe to replay.
CREATE TABLE IF NOT EXISTS public."ExperienceSnapshot" (
  "organizationId" TEXT PRIMARY KEY REFERENCES public."Organization"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  "reportDay" DATE NOT NULL,
  "generatedAt" TIMESTAMPTZ(3) NOT NULL,
  "payload" JSONB NOT NULL,
  CONSTRAINT "experience_echo_only" CHECK ("organizationId" = 'org_echo_spirits'),
  CONSTRAINT "experience_snapshot_contract" CHECK (
    jsonb_typeof("payload") = 'object' AND "payload" ?& ARRAY['version','today','source','last','mtd','ytd','upcoming']
    AND "payload"->>'version' = '1' AND ("payload"->>'today')::date = "reportDay"
  )
);
REVOKE ALL ON TABLE public."ExperienceSnapshot" FROM PUBLIC;
