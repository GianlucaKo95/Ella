import { useState } from "react";
import { hoursBetween } from "../lib/dates";
import { joinNames } from "../lib/format";
import { DatePicker } from "./DatePicker";
import { TimeSelect } from "./ui";

export type TimesheetValues = {
  actual_start: string;
  actual_end: string;
  break_minutes: number;
  note: string | null;
};

// Formular für eine gearbeitete Zeit, gemeinsam für Mitarbeiter ("Stunden") und
// Admin ("Stundenzettel"). Mit `dateRange` gehört die Zeit zu keiner Schicht und
// bekommt ein frei wählbares Datum.
export function TimesheetForm({
  initial,
  initialDate = "",
  dateRange,
  shiftsOn,
  markedDates,
  notePlaceholder,
  disabled = false,
  deleteLabel = "Löschen",
  onSave,
  onCancel,
  onDelete
}: {
  initial: TimesheetValues;
  initialDate?: string;
  dateRange?: { min: string; max: string };
  shiftsOn?: (date: string) => string[]; // geplante Schichten des Tages, als Text
  markedDates?: Set<string>;
  notePlaceholder: string;
  disabled?: boolean;
  deleteLabel?: string;
  onSave: (values: TimesheetValues, date: string) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [date, setDate] = useState(initialDate);
  const [start, setStart] = useState(initial.actual_start);
  const [end, setEnd] = useState(initial.actual_end);
  const [breakMinutes, setBreakMinutes] = useState(String(initial.break_minutes));
  const [note, setNote] = useState(initial.note ?? "");
  const [saving, setSaving] = useState(false);

  const pause = Math.max(0, Math.round(Number(breakMinutes)) || 0);
  const hours = hoursBetween(start, end);
  const problem =
    hours <= 0
      ? "Das Ende muss nach dem Anfang liegen"
      : hours - pause / 60 <= 0
        ? "Die Pause ist länger als die Arbeitszeit"
        : null;
  // Schützt vor doppelt gezählten Stunden, verbietet aber nichts.
  const sameDay = dateRange && shiftsOn ? shiftsOn(date) : [];

  async function save() {
    setSaving(true);
    await onSave({ actual_start: start, actual_end: end, break_minutes: pause, note: note.trim() || null }, date);
    setSaving(false);
  }

  return (
    <>
      {dateRange && (
        <DatePicker label="Datum" value={date} min={dateRange.min} max={dateRange.max} marked={markedDates} onChange={setDate} />
      )}
      {sameDay.length > 0 && (
        <p className="hint">
          An dem Tag gibt es schon eine Schicht: {joinNames(sameDay)}. Trag hier nur zusätzliche Zeit ein. Hat die Schicht
          länger gedauert, ändere sie in der Liste.
        </p>
      )}
      <div className="time-range">
        <TimeSelect label="Von" value={start} onChange={setStart} />
        <TimeSelect label="Bis" value={end} onChange={setEnd} />
      </div>
      <label className="field">
        <span className="label">Pause in Minuten</span>
        <input
          className="w-num"
          type="number"
          inputMode="numeric"
          min={0}
          step={5}
          value={breakMinutes}
          onChange={(e) => setBreakMinutes(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="label">{dateRange ? "Wofür? (optional)" : "Notiz (optional)"}</span>
        <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder={notePlaceholder} />
      </label>
      {problem && (
        <p className="hint warn" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <button className="btn" onClick={save} disabled={saving || disabled || !!problem}>
          {saving ? "Speichert…" : "Speichern"}
        </button>
        <button className="btn text" onClick={onCancel}>
          Abbrechen
        </button>
        {onDelete && (
          <button className="btn text danger" onClick={onDelete}>
            {deleteLabel}
          </button>
        )}
      </div>
    </>
  );
}
