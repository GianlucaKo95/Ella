// CSV-Export für den Admin (Stundenzettel). Bewusst ohne zusätzliche
// Bibliothek (xlsx/papaparse) — eine Handvoll Zeilen/Spalten rechtfertigt
// keine neue Abhängigkeit (vgl. ponytail-Prinzip: Standardbordmittel vor
// Dependency).
//
// Semikolon statt Komma als Trenner: deutsches Excel erwartet beim Öffnen
// von .csv-Dateien standardmäßig Semikolon (Komma ist dort der
// Dezimaltrenner) — sonst landet alles in einer Spalte.
// UTF-8-BOM vorangestellt, damit Excel Umlaute (ä/ö/ü/ß) korrekt erkennt
// statt als falsch codierte Zeichen darzustellen.

function escapeCsvField(value: string): string {
  if (/[;"\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const csvBody = rows.map((row) => row.map((cell) => escapeCsvField(String(cell))).join(";")).join("\r\n");
  const blob = new Blob(["\uFEFF" + csvBody], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
