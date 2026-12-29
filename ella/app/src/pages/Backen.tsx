import { useEffect, useState } from "react";
import { supabase, type Employee } from "../lib/supabase";
import { toDateStr } from "../lib/dates";
import { fmtDayLong } from "../lib/format";
import { IconChevronDown } from "../components/icons";

type BakeEntry = {
  id: string;
  date: string;
  quantity: number;
  cake_item_id: string;
  category: "kuchen" | "boden";
  // Feedback: "Es gibt vereinzelt Kuchen, die in der Planung ein Notizfeld
  // benötigen. Käse-Sahne-Torte, Blaubeer-Mascarpone (oder anderes Obst) und
  // Veganer Kuchen mit Zimtstreusel" — muss hier sichtbar sein, sonst weiß
  // die Back-Truppe nicht, welche Sorte gemeint ist.
  note: string | null;
  // Feedback: "Können wir die Sichtbarkeit so umstellen, dass jeder
  // Backtrupp nach Tagen sortiert die wöchentlichen Kuchen der anderen sehen
  // kann?" — bisher sah eine Truppe ausschließlich ihre eigenen Einträge
  // (RLS-Filter auf `bake_team_id = eigene Truppe`), jetzt alle
  // veröffentlichten. Ohne sichtbaren Truppennamen wäre das verwirrend, wer
  // welchen Kuchen backt — deshalb hier mitgeladen.
  bake_team_id: string | null;
};
type BakeTeam = { id: string; name: string };
type CakeItem = {
  id: string;
  name: string;
  default_unit: string;
  ingredients: string | null;
  recipe_note: string | null;
};
type RecipeIngredient = {
  id: string;
  cake_item_id: string;
  sort_order: number;
  ingredient: string;
  quantity: number | null;
  unit: string | null;
  note: string | null;
};

// Für Mitglieder einer Back-Truppe: welche Kuchen sind für sie an welchem Tag
// eingeplant, mit Detailansicht (Zutaten + Backanleitung) per Antippen.
export function Backen({ employee }: { employee: Employee }) {
  const [entries, setEntries] = useState<BakeEntry[]>([]);
  const [cakeItems, setCakeItems] = useState<CakeItem[]>([]);
  const [ingredients, setIngredients] = useState<RecipeIngredient[]>([]);
  const [bakeTeams, setBakeTeams] = useState<BakeTeam[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!employee.bake_team_id) {
      setLoading(false);
      return;
    }
    const todayStr = toDateStr(new Date());
    Promise.all([
      // Feedback: "jeder Backtrupp ... die wöchentlichen Kuchen der anderen
      // sehen kann" — kein `.eq("bake_team_id", ...)` mehr, zeigt jetzt alle
      // Truppen (RLS erlaubt das jeder Person mit eigener Truppe, s. Migration).
      supabase
        .from("bake_plan_entries")
        .select("id,date,quantity,cake_item_id,category,note,bake_team_id")
        .eq("status", "published")
        .gte("date", todayStr)
        .order("date"),
      supabase.from("cake_items").select("*").order("name"),
      supabase.from("cake_recipe_ingredients").select("*").order("sort_order"),
      supabase.from("bake_teams").select("id,name")
    ]).then(([entriesRes, cakesRes, ingrRes, teamsRes]) => {
      setEntries((entriesRes.data as BakeEntry[]) || []);
      setCakeItems((cakesRes.data as CakeItem[]) || []);
      setIngredients((ingrRes.data as RecipeIngredient[]) || []);
      setBakeTeams((teamsRes.data as BakeTeam[]) || []);
      setLoading(false);
    });
  }, [employee.bake_team_id]);

  if (!employee.bake_team_id) {
    return (
      <div>
        <h1>Backen</h1>
        <p className="empty">Du bist aktuell keiner Back-Truppe zugeordnet</p>
      </div>
    );
  }

  const cakeById = new Map(cakeItems.map((c) => [c.id, c]));
  const teamById = new Map(bakeTeams.map((t) => [t.id, t]));

  const renderEntry = (entry: BakeEntry) => {
    const cake = cakeById.get(entry.cake_item_id);
    const expanded = expandedId === entry.id;
    const structuredIngredients = ingredients
      .filter((i) => i.cake_item_id === entry.cake_item_id)
      .sort((a, b) => a.sort_order - b.sort_order);
    const teamName = entry.bake_team_id ? teamById.get(entry.bake_team_id)?.name ?? "?" : "Keine Truppe";
    const mine = entry.bake_team_id === employee.bake_team_id;
    return (
      <div key={entry.id}>
        <button type="button" className="row" aria-expanded={expanded} onClick={() => setExpandedId(expanded ? null : entry.id)}>
          <span className="grow">
            <span className={mine ? "strong" : ""}>{cake?.name ?? "–"}</span>
            {entry.note && <span className="sub">{entry.note}</span>}
            <span className="sub">{mine ? `${teamName}, deine Truppe` : teamName}</span>
          </span>
          <span className="end">
            {entry.quantity} {cake?.default_unit ?? ""}
          </span>
          <IconChevronDown />
        </button>
        {expanded && cake && (
          <div className="row-detail">
            <h3>Zutaten</h3>
            {structuredIngredients.length > 0 ? (
              <ul className="plain list">
                {structuredIngredients.map((i) => (
                  <li key={i.id} className="row" style={{ minHeight: 40 }}>
                    <span className="soft" style={{ width: 88, flex: "none" }}>
                      {i.quantity != null && `${i.quantity.toLocaleString("de-DE")} `}
                      {i.unit}
                    </span>
                    <span className="grow">
                      {i.ingredient}
                      {i.note && <span className="soft">, {i.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : cake.ingredients ? (
              <p className="pre">{cake.ingredients}</p>
            ) : (
              <p className="empty">Keine Zutaten hinterlegt</p>
            )}
            {cake.recipe_note && (
              <>
                <h3 style={{ margin: "12px 0 4px" }}>Backanleitung</h3>
                <p className="pre" style={{ margin: 0 }}>
                  {cake.recipe_note}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  // Feedback: "jeder Backtrupp nach Tagen sortiert die wöchentlichen Kuchen
  // der anderen sehen kann" — Tag ist jetzt die oberste Gruppierung statt
  // Kategorie (Kuchen/Böden bleibt als Unterteilung je Tag erhalten), damit
  // auf einen Blick sichtbar ist, was an welchem Tag über alle Truppen
  // hinweg gebacken wird.
  const dates = Array.from(new Set(entries.map((e) => e.date))).sort();

  return (
    <div>
      <h1>Backen</h1>
      {loading ? (
        <p className="soft">Lädt…</p>
      ) : entries.length === 0 ? (
        <p className="empty">Aktuell sind keine Backtermine veröffentlicht</p>
      ) : (
        dates.map((date) => {
          const dayEntries = entries.filter((e) => e.date === date);
          const groups = [
            { label: "Kuchen und Torten", items: dayEntries.filter((e) => e.category === "kuchen") },
            { label: "Böden", items: dayEntries.filter((e) => e.category === "boden") }
          ].filter((g) => g.items.length > 0);
          return (
            <section className="section" key={date} style={{ marginTop: 20 }}>
              <h2 style={{ marginBottom: 8 }}>{fmtDayLong(date)}</h2>
              <div className="stack-list">
                {groups.map((g) => (
                  <div className="card" key={g.label} style={{ paddingTop: 12, paddingBottom: 4 }}>
                    <span className="label">{g.label}</span>
                    <div className="list">{g.items.map(renderEntry)}</div>
                  </div>
                ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
