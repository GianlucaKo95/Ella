import { useState } from "react";
import { DAY_NAMES, addMonths, monthGrid, monthLabel, monthStartOf, parseDateStr, toDateStr } from "../lib/dates";
import { fmtDayLong } from "../lib/format";
import { IconCalendar, IconChevronLeft, IconChevronRight } from "./icons";

// Eigener Kalender statt <input type="date">: dessen Anzeige folgt der Geräte-
// sprache (im WebView der Home-Assistant-App teils "12/05/2026"), dasselbe
// Problem wie beim Zeitfeld (s. TimeSelect).
export function DatePicker({
  label,
  value,
  min,
  max,
  marked,
  onChange
}: {
  label: string;
  value: string;
  min: string;
  max: string;
  marked?: Set<string>; // Tage mit Punkt, z. B. geplante Schichten
  onChange: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => monthStartOf(parseDateStr(value)));
  const days = monthGrid(month);
  const visible = days[35].getMonth() === month.getMonth() ? days : days.slice(0, 35);
  const todayStr = toDateStr(new Date());

  function toggle() {
    if (!open) setMonth(monthStartOf(parseDateStr(value)));
    setOpen(!open);
  }

  return (
    <div className="field">
      <span className="label">{label}</span>
      <button type="button" className="date-field" aria-expanded={open} aria-label={`${label}: ${fmtDayLong(value)}`} onClick={toggle}>
        {fmtDayLong(value)} {value.slice(0, 4)}
        <IconCalendar />
      </button>
      {open && (
        <div className="date-panel">
          <div className="period">
            <h3 className="grow">{monthLabel(month)}</h3>
            <button type="button" className="icon-btn" aria-label="Voriger Monat" disabled={toDateStr(month) <= min} onClick={() => setMonth(addMonths(month, -1))}>
              <IconChevronLeft />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Nächster Monat"
              disabled={toDateStr(addMonths(month, 1)) > max}
              onClick={() => setMonth(addMonths(month, 1))}
            >
              <IconChevronRight />
            </button>
          </div>
          <div className="date-grid">
            {DAY_NAMES.map((d) => (
              <span className="cal-wd" key={d}>
                {d.slice(0, 2)}
              </span>
            ))}
            {visible.map((d) => {
              const dateStr = toDateStr(d);
              if (d.getMonth() !== month.getMonth()) return <span key={dateStr} />;
              const classes = [dateStr === value ? "on" : "", dateStr === todayStr ? "today" : "", marked?.has(dateStr) ? "marked" : ""];
              return (
                <button
                  type="button"
                  key={dateStr}
                  className={classes.filter(Boolean).join(" ")}
                  disabled={dateStr < min || dateStr > max}
                  aria-pressed={dateStr === value}
                  aria-label={`${fmtDayLong(d)}${marked?.has(dateStr) ? ", geplante Schicht" : ""}`}
                  onClick={() => {
                    onChange(dateStr);
                    setOpen(false);
                  }}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
