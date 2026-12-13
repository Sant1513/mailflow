-- NOT APPLIED. Run by hand, after the owner approves, on the database that has pg_cron (Supabase). Never part of prisma/migrations:
-- the embedded Postgres on the laptop has no pg_cron, and a migration that called cron.schedule would fail there.
--
-- Two new timers for the two new alert endpoints of dashboard-audit package E (2.6). Every new endpoint needs its own job
-- (a job that is only on the GitHub schedule is effectively not scheduled: see the 2026-12-01 reply-scan / bounce-scan finding).
--
--   mailflow-deliverability-digest   /api/cron/deliverability-digest   every 30 min, 03:00-08:30 UTC (08:30-14:00 IST)
--   mailflow-exceptions-report       /api/cron/exceptions-report       every 30 min, 03:15-08:45 UTC (08:45-14:15 IST)
--
-- Why every 30 minutes and not once a day: each endpoint does its work once per IST day (it claims the day first), and when nothing
-- could be sent it gives the day back, so the next call retries. A call that finds the day done answers in a few milliseconds.
-- The window ends at 14:15 IST, so a report that cannot go out all morning stops trying and the run history shows it as FAILED / SKIPPED.
--
-- Before running: read what exists and copy the exact command shape of a current job, so the secret and URL are the same ones
--   select jobid, jobname, schedule, command from cron.job where jobname like 'mailflow-%' order by jobname;
-- The shape below is the standard pg_net one with the CRON_SECRET kept in the Vault secret `mailflow_cron_secret`.
--
-- Undo:   select cron.unschedule('mailflow-deliverability-digest'); select cron.unschedule('mailflow-exceptions-report');
-- Laptop: the same two endpoints must be added to JOBS in laptop-server/start.mjs (see the hand-over note); the laptop is the only scheduler
--         while Supabase is paused.

do $$
declare
  base text := 'https://mailflowbymasai.vercel.app';  -- the app's public address (memory: MailFlow address); change if the app moves
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here: nothing scheduled. Add the two endpoints to the laptop scheduler instead.';
    return;
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise notice 'pg_net is not installed here: nothing scheduled.';
    return;
  end if;

  if not exists (select 1 from cron.job where jobname = 'mailflow-deliverability-digest') then
    perform cron.schedule(
      'mailflow-deliverability-digest',
      '*/30 3-8 * * *',
      format($cmd$select net.http_get(url := %L, headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'mailflow_cron_secret')), timeout_milliseconds := 60000)$cmd$, base || '/api/cron/deliverability-digest')
    );
  end if;

  if not exists (select 1 from cron.job where jobname = 'mailflow-exceptions-report') then
    perform cron.schedule(
      'mailflow-exceptions-report',
      '15,45 3-8 * * *',
      format($cmd$select net.http_get(url := %L, headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'mailflow_cron_secret')), timeout_milliseconds := 60000)$cmd$, base || '/api/cron/exceptions-report')
    );
  end if;
end
$$;
