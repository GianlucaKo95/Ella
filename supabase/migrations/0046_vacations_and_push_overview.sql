-- Urlaub von-bis, unabhängig vom gerade abgefragten Monat. Er geht der
-- Verfügbarkeit vor: in der Planung, beim automatischen Besetzen und beim
-- Schichttausch. Bereits zugewiesene Schichten bleiben unverändert, die App
-- weist beim Eintragen darauf hin.

create table if not exists vacations (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees (id) on delete cascade,
  start_date date not null,
  end_date date not null,
  created_at timestamptz not null default now(),
  constraint vacations_range check (end_date >= start_date)
);
create index if not exists vacations_employee_idx on vacations (employee_id, end_date);

alter table vacations enable row level security;
revoke all on vacations from anon;
grant select, insert, update, delete on vacations to authenticated, service_role;
create policy vacations_select on vacations for select
  using (employee_id = current_employee_id() or is_admin());
create policy vacations_admin_all on vacations for all
  using (is_admin()) with check (is_admin());
-- Rückwirkend trägt nur ein Admin etwas ein oder löscht es.
create policy vacations_own_insert on vacations for insert
  with check (employee_id = current_employee_id() and start_date >= (now() at time zone 'Europe/Berlin')::date);
create policy vacations_own_delete on vacations for delete
  using (employee_id = current_employee_id() and end_date >= (now() at time zone 'Europe/Berlin')::date);

create or replace function on_vacation(target_employee uuid, check_date date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from vacations v
    where v.employee_id = target_employee and check_date between v.start_date and v.end_date
  );
$$;
-- Nur für die Funktionen unten, sonst könnte jeder fremden Urlaub abfragen.
revoke execute on function on_vacation(uuid, date) from public, anon, authenticated;

-- Schichttausch: sonst unverändert gegenüber 0034.
create or replace function colleagues_available_for(
  check_date date,
  check_start_time time default null,
  check_end_time time default null
)
returns table(employee_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  target_dow int := extract(isodow from check_date)::int - 1; -- 0=Mo..6=So
begin
  return query
  select e.id
  from employees e
  where e.active = true
    and not on_vacation(e.id, check_date)
    and coalesce(
      (
        select ae.available
               and (check_start_time is null or ae.from_time is null or ae.to_time is null
                    or (check_start_time >= ae.from_time and check_start_time < ae.to_time))
        from availability_entries ae
        where ae.employee_id = e.id and ae.kind = 'one_time' and ae.specific_date = check_date
        limit 1
      ),
      (
        select ae.available
               and (check_start_time is null or ae.from_time is null or ae.to_time is null
                    or (check_start_time >= ae.from_time and check_start_time < ae.to_time))
        from availability_entries ae
        where ae.employee_id = e.id and ae.kind = 'recurring' and ae.day_of_week = target_dow
        limit 1
      ),
      false
    )
    and not exists (
      select 1
      from shifts s
      where s.employee_id = e.id
        and s.date = check_date
        and s.status = 'published'
        and (
          check_start_time is null or check_end_time is null
          or (s.start_time < check_end_time and s.end_time > check_start_time)
        )
    );
end;
$$;

-- Erinnerung: Backtage im Urlaub zählen nicht als offen, sonst wie 0045.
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
      and not on_vacation(e.id, b.date)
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

-- Wer bekommt überhaupt Push? Die Abos selbst enthalten Schlüssel und bleiben
-- privat, Admins erfahren nur, ob es eines gibt.
create or replace function employees_with_push() returns table (employee_id uuid)
language sql stable security definer set search_path = public as $$
  select distinct p.employee_id from push_subscriptions p where is_admin();
$$;
revoke execute on function employees_with_push() from public, anon;
grant execute on function employees_with_push() to authenticated;
