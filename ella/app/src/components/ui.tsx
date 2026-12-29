import { useEffect, useRef, type ReactNode } from "react";
import { formatDayMonth, timeParts } from "../lib/dates";
import type { useBillingPeriod } from "../lib/useBillingPeriod";
import { IconChevronLeft, IconChevronRight, IconClose } from "./icons";

const STRIPES = 15;

// Markisenkante aus dem Logo (Salbei/Weiß) — bewusst nur auf der Schichtkarte.
export function Awning() {
  return (
    <svg className="awning" viewBox={`0 0 ${STRIPES * 10} 14`} preserveAspectRatio="none" aria-hidden="true" stroke="var(--sage)">
      {Array.from({ length: STRIPES }, (_, i) => (
        <path
          key={i}
          d={`M${i * 10} -1h10v10a5 4.5 0 0 1-10 0z`}
          fill={i % 2 === 0 ? "var(--sage)" : "var(--awning-light)"}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

export function Brand() {
  return (
    <span className="brand">
      <img src="/logo.png" alt="Frau Ella Kaufladen &amp; Café" />
      Ella
    </span>
  );
}

export function PeriodNav({
  title,
  onPrev,
  onNext,
  onToday,
  todayLabel = "Heute",
  prevDisabled = false
}: {
  title: string;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  todayLabel?: string;
  prevDisabled?: boolean;
}) {
  return (
    <div className="period">
      <h1>{title}</h1>
      <button type="button" className="icon-btn" onClick={onPrev} disabled={prevDisabled} aria-label="Zurück">
        <IconChevronLeft />
      </button>
      <button type="button" className="btn text" onClick={onToday}>
        {todayLabel}
      </button>
      <button type="button" className="icon-btn" onClick={onNext} aria-label="Weiter">
        <IconChevronRight />
      </button>
    </div>
  );
}

// Kopf von "Stunden" und "Stundenzettel": immer der hinterlegte Abrechnungszeitraum.
export function BillingPeriodNav({ billing }: { billing: ReturnType<typeof useBillingPeriod> }) {
  const { period } = billing;
  if (!period) {
    return (
      <>
        <h1>Abrechnungszeitraum</h1>
        {billing.failed ? (
          <p className="alert" role="alert">
            Der Abrechnungszeitraum konnte nicht geladen werden. Bitte lade die Seite neu.
          </p>
        ) : (
          <p>Lädt…</p>
        )}
      </>
    );
  }
  const [from, to] = [period.start.getFullYear(), period.end.getFullYear()];
  return (
    <>
      <span className="sub">Abrechnungszeitraum {from === to ? to : `${from}/${to}`}</span>
      <PeriodNav
        title={`${formatDayMonth(period.start)}–${formatDayMonth(period.end)}`}
        onPrev={billing.prev}
        prevDisabled={!billing.hasPrev}
        onNext={billing.next}
        onToday={billing.current}
        todayLabel="Aktuell"
      />
    </>
  );
}

let openSheets = 0;

export function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    // Tastatur und Screenreader bleiben im Bogen, solange er offen ist.
    const onKey = (e: KeyboardEvent) => {
      // Liegt eine Rückfrage über diesem Bogen, gehört die Taste ihr.
      const sheets = document.querySelectorAll(".sheet");
      if (sheets[sheets.length - 1] !== ref.current) return;
      if (e.key === "Escape") return close.current();
      if (e.key !== "Tab" || !ref.current) return;
      const items = ref.current.querySelectorAll<HTMLElement>("button:not(:disabled),select,input,textarea,a[href]");
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === ref.current)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && (active === last || !ref.current.contains(active))) {
        e.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    // Hintergrund nicht mitscrollen lassen, solange der Bogen offen ist.
    openSheets += 1;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      openSheets -= 1;
      if (openSheets === 0) document.body.style.overflow = "";
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-head">
          <div className="grow">
            <h2>{title}</h2>
            {subtitle && <span className="sub">{subtitle}</span>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            <IconClose />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// Stunde/Minute getrennt als <select> statt eines nativen <input type="time">
// (s. timeParts() in lib/dates.ts) — garantiert überall die gewünschte
// 24h-Darstellung, unabhängig von Geräte-/Browser-Locale.
const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

export function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [h, m] = timeParts(value);
  // Zeiten außerhalb des 5-Minuten-Rasters trotzdem korrekt anzeigen.
  const minutes = MINUTES.includes(m) ? MINUTES : [...MINUTES, m].sort();
  return (
    <div>
      <span className="label">{label}</span>
      <div className="time">
        <select aria-label={`${label}, Stunde`} value={h} onChange={(e) => onChange(`${e.target.value}:${m}`)}>
          {HOURS.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <span>:</span>
        <select aria-label={`${label}, Minute`} value={m} onChange={(e) => onChange(`${h}:${e.target.value}`)}>
          {minutes.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
    </div>
  );
}
