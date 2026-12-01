BEGIN;

CREATE TABLE public.site_rum_visit_stats (
  account_id TEXT NOT NULL,
  site_tag TEXT NOT NULL,
  hostname TEXT NOT NULL,
  visit_date DATE NOT NULL,
  visits BIGINT NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  finalized_at TIMESTAMPTZ NULL,
  PRIMARY KEY (account_id, site_tag, hostname, visit_date),
  CONSTRAINT site_rum_visit_stats_account_not_empty CHECK (length(btrim(account_id)) > 0),
  CONSTRAINT site_rum_visit_stats_site_not_empty CHECK (length(btrim(site_tag)) > 0),
  CONSTRAINT site_rum_visit_stats_hostname_normalized
    CHECK (length(hostname) > 0 AND hostname = lower(btrim(hostname))),
  CONSTRAINT site_rum_visit_stats_visits_nonnegative CHECK (visits >= 0),
  CONSTRAINT site_rum_visit_stats_date_not_future
    CHECK (visit_date <= (observed_at AT TIME ZONE 'Asia/Seoul')::date),
  CONSTRAINT site_rum_visit_stats_finalized_day_completed
    CHECK (
      finalized_at IS NULL
      OR visit_date < (finalized_at AT TIME ZONE 'Asia/Seoul')::date
    )
);

COMMENT ON TABLE public.site_rum_visit_stats IS
  'Daily Cloudflare Web Analytics RUM visits with bot traffic excluded, isolated by account, analytics site and hostname. Legacy edge visits remain in site_visit_stats and must not be copied here.';
COMMENT ON COLUMN public.site_rum_visit_stats.visits IS
  'Absolute bot-excluded RUM visits for the KST calendar date, not unique people or edge HTTP visits';
COMMENT ON COLUMN public.site_rum_visit_stats.visit_date IS
  'Calendar date in Asia/Seoul represented by this snapshot';
COMMENT ON COLUMN public.site_rum_visit_stats.observed_at IS
  'Time when the RUM visits value was observed; older observations cannot replace newer ones';
COMMENT ON COLUMN public.site_rum_visit_stats.finalized_at IS
  'Time when a completed KST date was refreshed; null while provisional';

GRANT SELECT, INSERT, UPDATE
ON TABLE public.site_rum_visit_stats
TO ddongmy_app;

INSERT INTO public.schema_migrations (version, description)
VALUES ('004', 'create isolated bot-excluded RUM visit snapshots');

COMMIT;
