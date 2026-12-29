-- Backzeiten im Stundenzettel: Wer in einer Truppe ist, bestätigt für jeden
-- veröffentlichten Backtag seine Zeit (gleiche Zuordnung wie im Kalender).
-- Backtermine haben keine shifts-Zeile, der Eintrag trägt deshalb wie
-- zusätzliche Zeit ein eigenes Datum. RLS aus 0040/0041 gilt damit unverändert.

alter table timesheet_entries add column if not exists is_baking boolean not null default false;
alter table timesheet_entries drop constraint if exists timesheet_entries_baking_has_date;
alter table timesheet_entries add constraint timesheet_entries_baking_has_date check (not is_baking or date is not null);
create unique index if not exists timesheet_entries_one_baking_per_day on timesheet_entries (employee_id, date) where is_baking;

-- Die Erinnerung zählt offene Backtage mit, sonst wie 0044.
create or replace function claim_timesheet_reminders(at_time timestamptz default now())
returns table (employee_id uuid, body text)
language plpgsql security definer set search_path = public
as $$
#variable_conflict use_column
declare
  local_now timestamp := at_time at time zone 'Europe/Berlin';
  today date := local_now::date;
  period_start date := billing_period_start(today);
  last_day date := (period_start + interval '1 month')::date - 1;
begin
  if today not in (last_day - 2, last_day) or extract(hour from local_now) < 17 then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('timesheet_reminders'));

  return query
  with open_days as (
    select s.employee_id as emp, s.date as day, 'shift' as kind
    from shifts s
    where s.status = 'published'
      and s.date between period_start and today
      -- Ganztags zählt erst, wenn auch die letzte Schicht des Tages vorbei ist.
      and not exists (
        select 1 from shifts later
        where later.employee_id = s.employee_id and later.date = s.date
          and later.status = 'published' and later.date + later.end_time > local_now
      )
      and not exists (select 1 from timesheet_entries t where t.shift_id = s.id)
    union -- mehrere Schichten oder Kuchen am selben Tag nur einmal
    select e.id, b.date, 'baking'
    from bake_plan_entries b
    join employees e on e.bake_team_id = b.bake_team_id
    where b.status = 'published'
      and b.date between period_start and today
      and not exists (
        select 1 from timesheet_entries t where t.employee_id = e.id and t.date = b.date and t.is_baking
      )
  ),
  due as (
    select o.emp, count(*) as open_count
    from open_days o
    join employees e on e.id = o.emp and e.active
    where not exists (
      select 1 from notifications_log n
      where n.target_employee_id = o.emp
        and n.type = 'timesheet_reminder'
        and (n.sent_at at time zone 'Europe/Berlin')::date = today
    )
    group by o.emp
  )
  insert into notifications_log (type, target_employee_id, body, channel, link, sent_at)
  select
    'timesheet_reminder',
    due.emp,
    'Deine Stunden für ' || case when due.open_count = 1 then 'einen Dienst' else due.open_count || ' Dienste' end
      || ' fehlen noch. Trag sie '
      || case when today = last_day then 'heute noch' else 'bis ' || to_char(last_day, 'DD.MM.') end
      || ' ein, sonst zählen 0 Stunden.',
    'web_push',
    '/stunden',
    at_time
  from due
  returning notifications_log.target_employee_id, notifications_log.body;
end;
$$;
