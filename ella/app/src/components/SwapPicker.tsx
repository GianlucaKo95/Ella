// Auswahl, wem eine eigene Schicht angeboten wird — gleiche Bedienung auf Home
// und im Kalender, der Zustand liegt bei der jeweiligen Seite.
export function SwapPicker({
  loading,
  colleagues,
  target,
  onTarget,
  onOffer,
  onCancel
}: {
  loading: boolean;
  colleagues: { id: string; name: string }[];
  target: string;
  onTarget: (id: string) => void;
  onOffer: () => void;
  onCancel: () => void;
}) {
  const nobody = !loading && colleagues.length === 0;
  return (
    <div className="form">
      {loading && <p className="hint">Prüfe Verfügbarkeit…</p>}
      {nobody && <p className="hint">Für diese Schicht hat niemand „kann“ angegeben.</p>}
      {!loading && !nobody && (
        <label className="field" style={{ marginBottom: 8 }}>
          <span className="label">Wem möchtest du die Schicht anbieten?</span>
          <select value={target} onChange={(e) => onTarget(e.target.value)}>
            <option value="">Bitte wählen</option>
            {colleagues.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="actions">
        {!loading && !nobody && (
          <button className="btn" disabled={!target} onClick={onOffer}>
            Anbieten
          </button>
        )}
        <button className={nobody || loading ? "btn text flush" : "btn text"} onClick={onCancel}>
          Abbrechen
        </button>
      </div>
    </div>
  );
}
