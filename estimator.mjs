// כמה הדירה שווה? — standalone estimator, zero dependencies (Node 18+).
//
// estimate = pricePerSqm × sqm × Π(1 + adjustmentPct/100), rounded to ₪10k.
// pricePerSqm comes from, in order:
//   1. weighted median of real comparable transactions you supply, or
//   2. an embedded city baseline table (dated snapshot, see CITY_BASELINE).
//
// IMPORTANT, honestly:
// - The adjustment coefficients below are a hand-written heuristic.
//   They were NOT learned from data (no regression, no training).
// - Double-counting risk: comparable prices already reflect those
//   apartments' parking/elevator/balcony, and the factor is applied on top.
// - This file does NOT fetch transactions and uses NO tokens / no LLM.
//   Feed it deals you obtained legitimately (JSON/CSV export, your own DB).
//   The government Govmap API is reCAPTCHA-gated; do not circumvent that.
// - Output is an estimate only — לא שומת מקרקעין (not a formal appraisal).

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------------------
// City baseline snapshot. Source as declared in the original Space:
// Tax Authority transaction register, summarized by Semerenko Group,
// 12 months to 2026-09-17. Only values verified from that build are included;
// add more cities from a sourced, dated table — do not invent numbers.
// ---------------------------------------------------------------------------
export const CITY_BASELINE = {
  "רחובות": { pricePerSqm: 25990, deals: 818 },
  "תל אביב-יפו": { pricePerSqm: 55950 },
  "חיפה": { pricePerSqm: 19230 },
};
export const BASELINE_SOURCE =
  "מרשם עסקאות רשות המסים, סיכום Semerenko Group, 12 חודשים עד 17.9.2026";

// ---------------------------------------------------------------------------
// Adjustments (percent). Heuristic constants — calibrate before real use.
// input: {
//   propertyType: "apartment" | "garden" | "penthouse",
//   parking: number, balcony: boolean, mamad: boolean,
//   condition: "renovated" | "good" | "needs_renovation",
//   floor: number, totalFloors?: number, elevator: boolean,
//   yearBuilt?: number,
// }
// ---------------------------------------------------------------------------
export function adjustmentsFor(input) {
  const adj = [];
  const add = (label, pct) => { if (pct !== 0) adj.push({ label, pct }); };
  const type = input.propertyType ?? "apartment";

  if (type === "garden") add("דירת גן", 6);
  if (type === "penthouse") add("פנטהאוז", 10);

  const parkingPct = { 0: -2, 1: 2.5, 2: 4.5, 3: 6, 4: 7 }[input.parking ?? 0]
    ?? ((input.parking ?? 0) >= 5 ? 8 : 0);
  add(`חניות: ${input.parking ?? 0}`, parkingPct);

  if (input.balcony) add("מרפסת", 1.5);
  if (input.mamad) add("ממ״ד", 1.5);

  if (input.condition === "renovated") add("משופצת", 5);
  if (input.condition === "needs_renovation") add("דורשת שיפוץ", -6);

  const floor = input.floor ?? 0;
  if (input.elevator && floor >= 2) add("מעלית", 1.5);
  if (!input.elevator && floor >= 3 && floor <= 4) add("קומה גבוהה בלי מעלית", -4);
  if (!input.elevator && floor >= 5) add("קומה גבוהה בלי מעלית", -6);
  if (floor === 0 && type === "apartment") add("קומת קרקע", -3);
  if (type === "apartment" && input.elevator && input.totalFloors > 1
      && floor === input.totalFloors) add("קומה אחרונה", 2);
  if (input.elevator && floor >= 8) add("קומה גבוהה עם מעלית", 1.5);

  if (input.yearBuilt) {
    let agePct = input.yearBuilt >= 2016 ? 4
      : input.yearBuilt >= 2005 ? 2
      : input.yearBuilt >= 1985 ? 0 : -3;
    // A renovated old building keeps only half the age penalty.
    if (agePct < 0 && input.condition === "renovated") agePct = Math.round(agePct / 2);
    add(`שנת בנייה ${input.yearBuilt}`, agePct);
  }
  // Note: rooms have no direct coefficient. They only weight comparables.
  return adj;
}

export const adjustmentFactor = (adjustments) =>
  adjustments.reduce((f, a) => f * (1 + a.pct / 100), 1);

// ---------------------------------------------------------------------------
// Comparable transactions.
// deal: { date: "2026-03-15", price: 2450000, sqm: 98, rooms?: 4,
//         street?: "הרצל", houseNumber?: 100, distanceM?: 350,
//         propertyType?: "דירה" }
// ---------------------------------------------------------------------------
const EXCLUDED_KEYWORDS = [
  "מגרש", "קרקע", "חנות", "משרד", "מחסן", "תעשייה",
  "בית פרטי", "קוטג", "דו-משפחתי", "וילה",
];

const monthsBetween = (from, to) =>
  (to.getFullYear() - from.getFullYear()) * 12
  + (to.getMonth() - from.getMonth())
  + (to.getDate() - from.getDate()) / 30.44;

export function scoreDeals(deals, input, now = new Date()) {
  const seen = new Set();
  let scored = [];
  for (const d of deals ?? []) {
    const date = new Date(d.date);
    if (Number.isNaN(date) || !(d.price > 0) || !(d.sqm >= 25)) continue;
    const pricePerSqm = d.price / d.sqm;
    if (pricePerSqm < 4000 || pricePerSqm > 160000) continue;
    if (EXCLUDED_KEYWORDS.some((k) => (d.propertyType ?? "").includes(k))) continue;
    const ageMonths = monthsBetween(date, now);
    if (ageMonths < -1 || ageMonths > 42) continue;

    const key = [d.date, d.price, d.street ?? "", d.houseNumber ?? "", d.sqm].join("|");
    if (seen.has(key)) continue;
    seen.add(key);

    // Recency half-life 18 months; similarity in rooms / size / distance.
    let weight = Math.pow(0.5, ageMonths / 18);
    if (d.rooms != null && input.rooms != null)
      weight *= Math.exp(-Math.abs(d.rooms - input.rooms) * 0.45);
    weight *= Math.exp(-Math.abs(Math.log(d.sqm / input.sqm)) * 0.8);
    if (d.distanceM != null) weight *= Math.exp(-d.distanceM / 900);

    scored.push({ ...d, pricePerSqm, ageMonths, weight });
  }

  if (scored.length >= 6) { // trim outliers around the plain median
    const sorted = [...scored].sort((a, b) => a.pricePerSqm - b.pricePerSqm);
    const median = sorted[Math.floor(sorted.length / 2)].pricePerSqm;
    scored = scored.filter(
      (d) => d.pricePerSqm >= 0.55 * median && d.pricePerSqm <= 1.8 * median);
  }
  return scored.sort((a, b) => a.pricePerSqm - b.pricePerSqm);
}

export function weightedQuantile(sortedByValue, q) {
  const total = sortedByValue.reduce((s, d) => s + d.weight, 0);
  let acc = 0;
  for (const d of sortedByValue) {
    acc += d.weight;
    if (acc >= q * total) return d.pricePerSqm;
  }
  return sortedByValue.at(-1).pricePerSqm;
}

const round10k = (n) => Math.round(n / 10000) * 10000;

// ---------------------------------------------------------------------------
// Main entry. input adds: { city, sqm, rooms } to the fields above.
// Returns { kind: "comparables" | "baseline" | "none", estimate, low, high,
//           pricePerSqm, confidence, adjustments, comparablesUsed, source }
// ---------------------------------------------------------------------------
export function estimateApartment(input, deals = [], now = new Date()) {
  if (!(input.sqm > 0)) throw new Error("sqm must be a positive number");
  const adjustments = adjustmentsFor(input);
  const factor = adjustmentFactor(adjustments);
  const scored = scoreDeals(deals, input, now);

  if (scored.length >= 3) {
    const median = weightedQuantile(scored, 0.5);
    const q1 = weightedQuantile(scored, 0.25);
    const q3 = weightedQuantile(scored, 0.75);
    const estimate = round10k(median * input.sqm * factor);
    const recent = scored.filter((d) => d.ageMonths <= 18).length;
    const dispersion = (q3 - q1) / median;
    const confidence =
      scored.length >= 10 && recent >= 6 && dispersion < 0.4 ? "high"
      : scored.length >= 5 && recent >= 3 ? "medium" : "low";
    return {
      kind: "comparables",
      estimate,
      low: round10k(Math.min(q1 * input.sqm * factor, estimate * 0.94)),
      high: round10k(Math.max(q3 * input.sqm * factor, estimate * 1.06)),
      pricePerSqm: Math.round(median * factor),
      confidence, adjustments,
      comparablesUsed: scored.length,
      comparables: scored,
      source: "עסקאות השוואה שסופקו לקוד",
    };
  }

  const baseline = CITY_BASELINE[input.city];
  if (baseline) {
    const estimate = round10k(baseline.pricePerSqm * input.sqm * factor);
    return {
      kind: "baseline",
      estimate,
      low: round10k(estimate * 0.88),
      high: round10k(estimate * 1.12),
      pricePerSqm: Math.round(baseline.pricePerSqm * factor),
      confidence: "low", adjustments,
      comparablesUsed: scored.length,
      comparables: scored,
      source: BASELINE_SOURCE,
    };
  }

  return {
    kind: "none", estimate: null, low: null, high: null, pricePerSqm: null,
    confidence: "low", adjustments, comparablesUsed: scored.length,
    comparables: scored,
    source: "אין בסיס לעיר הזו ואין מספיק עסקאות השוואה (נדרשות לפחות 3)",
  };
}

// ---------------------------------------------------------------------------
// CLI:
//   node estimator.mjs --city רחובות --sqm 100 --rooms 4 --floor 3 \
//     --total-floors 8 --parking 1 --elevator --balcony --mamad \
//     --year 2010 --condition good [--comparables deals.json]
// deals.json = array of deal objects as documented above.
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    out[key] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = parseArgs(process.argv.slice(2));
  const input = {
    city: a.city, sqm: Number(a.sqm), rooms: Number(a.rooms) || undefined,
    floor: Number(a.floor) || 0,
    totalFloors: Number(a["total-floors"]) || undefined,
    parking: Number(a.parking) || 0,
    elevator: !!a.elevator, balcony: !!a.balcony, mamad: !!a.mamad,
    yearBuilt: Number(a.year) || undefined,
    condition: a.condition ?? "good",
    propertyType: a.type ?? "apartment",
  };
  const deals = a.comparables
    ? JSON.parse(readFileSync(a.comparables, "utf8")) : [];
  const r = estimateApartment(input, deals);
  const ils = (n) => n == null ? "—" : "₪" + n.toLocaleString("he-IL");
  console.log(`סוג הערכה: ${r.kind} | ביטחון: ${r.confidence} | עסקאות: ${r.comparablesUsed}`);
  console.log(`הערכה: ${ils(r.estimate)}  (טווח ${ils(r.low)} – ${ils(r.high)})`);
  console.log(`מחיר למ״ר אפקטיבי: ${ils(r.pricePerSqm)}`);
  for (const adj of r.adjustments)
    console.log(`  התאמה: ${adj.label} ${adj.pct > 0 ? "+" : ""}${adj.pct}%`);
  console.log(`מקור: ${r.source}`);
  console.log("הערכה בלבד — לא שומת מקרקעין.");
}
