import { fmtDayLong, typeLabel, type ShiftType } from "../lib/format";

type ShiftRef = { date: string; shift_type: ShiftType } | null;

// Offene Vorgänge für Admins, identisch auf Home und in der Planung.
function Request({ shift, children, onConfirm, onDecline }: { shift: ShiftRef; children: React.ReactNode; onConfirm: () => void; onDecline: () => void }) {
  return (
    <div className="request">
      <p>
        {children}
        {shift && (
          <span className="sub">
            {typeLabel(shift.shift_type)}schicht am {fmtDayLong(shift.date)}
          </span>
        )}
      </p>
      <div className="actions">
        <button className="btn" onClick={onConfirm}>
          Bestätigen
        </button>
        <button className="btn text" onClick={onDecline}>
          Ablehnen
        </button>
      </div>
    </div>
  );
}

export function SwapRequest({
  swap,
  onConfirm,
  onDecline
}: {
  swap: { requested_by_employee: { name: string } | null; offered_to_employee: { name: string } | null; shifts: ShiftRef };
  onConfirm: () => void;
  onDecline: () => void;
}) {
  return (
    <Request shift={swap.shifts} onConfirm={onConfirm} onDecline={onDecline}>
      <span className="strong">{swap.offered_to_employee?.name ?? "?"}</span> übernimmt von{" "}
      <span className="strong">{swap.requested_by_employee?.name ?? "?"}</span>
    </Request>
  );
}

export function ClaimRequest({
  claim,
  onConfirm,
  onDecline
}: {
  claim: { claimant: { name: string } | null; shifts: ShiftRef };
  onConfirm: () => void;
  onDecline: () => void;
}) {
  return (
    <Request shift={claim.shifts} onConfirm={onConfirm} onDecline={onDecline}>
      <span className="strong">{claim.claimant?.name ?? "?"}</span> kann übernehmen
    </Request>
  );
}
