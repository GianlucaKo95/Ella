-- 1) Admins tragen Stunden nach oder ändern sie: festhalten, wer einen Eintrag
--    zuletzt bearbeitet hat. Setzt ein Trigger, nicht der Client.
alter table timesheet_entries
  add column if not exists edited_by uuid references employees (id) on delete set null;

create or replace function set_timesheet_editor()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  new.edited_by := current_employee_id();
  return new;
end;
$$;

drop trigger if exists timesheet_entries_set_editor on timesheet_entries;
create trigger timesheet_entries_set_editor
  before insert or update of shift_id, date, employee_id, actual_start, actual_end, break_minutes, note, edited_by
  on timesheet_entries
  for each row execute function set_timesheet_editor();

-- 2) Erinnerung an unbestätigte Schichten kurz vor Ende des Abrechnungszeitraums.
alter table notifications_log drop constraint if exists notifications_log_type_check;
alter table notifications_log add constraint notifications_log_type_check
  check (type in (
    'shift_published', 'bake_plan_published', 'announcement',
    'swap_accepted', 'availability_submitted', 'reminder', 'shift_cancelled',
    'shift_claim_submitted', 'timesheet_reminder'
  ));

-- Beginn des Abrechnungszeitraums, in dem `on_date` liegt.
create or replace function billing_period_start(on_date date)
returns date
language sql stable security definer set search_path = public
as $$
  select date_trunc('month', on_date - (billing_period_start_day - 1))::date + (billing_period_start_day - 1)
  from app_settings
  where id = true;
$$;

create or replace function current_billing_period_start()
returns date
language sql stable security definer set search_path = public
as $$
  select billing_period_start((now() at time zone 'Europe/Berlin')::date);
$$;

-- Legt die fälligen Erinnerungen an und gibt sie zum Verschicken zurück.
-- Fällig: zwei Tage vor Ende und am letzten Tag, jeweils ab 17 Uhr, für alle
-- Aktiven mit beendeten, noch nicht bestätigten Schichten im laufenden Zeitraum.
-- Höchstens einmal pro Person und Tag, mehrfaches Aufrufen ist also harmlos.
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
    select s.employee_id as emp, count(*) as open_count
    from shifts s
    join employees e on e.id = s.employee_id and e.active
    where s.status = 'published'
      and s.date between period_start and today
      and s.date + s.end_time <= local_now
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

-- Nur die Edge Function remind-timesheets (Service Role) darf das auslösen.
revoke execute on function claim_timesheet_reminders(timestamptz) from public, anon, authenticated;
grant execute on function claim_timesheet_reminders(timestamptz) to service_role;
