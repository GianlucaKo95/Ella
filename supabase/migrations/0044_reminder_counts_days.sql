-- Früh und Spät am selben Tag bestätigt man in der App mit einem Eintrag
-- ("Ganztags"). Die Erinnerung zählt deshalb Tage statt einzelner Schichten.
-- Sonst unverändert gegenüber 0041, die Rechte bleiben bei "or replace" erhalten.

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
  with due as (
    select s.employee_id as emp, count(distinct s.date) as open_count
    from shifts s
    join employees e on e.id = s.employee_id and e.active
    where s.status = 'published'
      and s.date between period_start and today
      -- Ganztags zählt erst, wenn auch die letzte Schicht des Tages vorbei ist.
      and not exists (
        select 1 from shifts later
        where later.employee_id = s.employee_id and later.date = s.date
          and later.status = 'published' and later.date + later.end_time > local_now
      )
      and not exists (select 1 from timesheet_entries t where t.shift_id = s.id)
      and not exists (
        select 1 from notifications_log n
        where n.target_employee_id = s.employee_id
          and n.type = 'timesheet_reminder'
          and (n.sent_at at time zone 'Europe/Berlin')::date = today
      )
    group by s.employee_id
  )
  insert into notifications_log (type, target_employee_id, body, channel, link, sent_at)
  select
    'timesheet_reminder',
    due.emp,
    case when due.open_count = 1 then 'Eine Schicht ist' else due.open_count || ' Schichten sind' end
      || ' noch nicht bestätigt. Trag deine Stunden '
      || case when today = last_day then 'heute noch' else 'bis ' || to_char(last_day, 'DD.MM.') end
      || ' ein, sonst zählen sie mit 0 Stunden.',
    'web_push',
    '/stunden',
    at_time
  from due
  returning notifications_log.target_employee_id, notifications_log.body;
end;
$$;
