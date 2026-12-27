import { test } from "node:test";
import assert from "node:assert/strict";
import { adjustmentsFor, estimateApartment, scoreDeals } from "./estimator.mjs";

const base = {
  city: "רחובות", sqm: 100, rooms: 4, floor: 3, totalFloors: 8,
  parking: 1, elevator: true, balcony: true, mamad: true,
  yearBuilt: 2010, condition: "good", propertyType: "apartment",
};

test("baseline: Rehovot 100sqm with adjustments", () => {
  const r = estimateApartment(base, []);
  assert.equal(r.kind, "baseline");
  // factor = 1.025 parking × 1.015 balcony × 1.015 mamad × 1.015 elevator × 1.02 age
  const expected = Math.round(25990 * 100 * 1.025 * 1.015 ** 3 * 1.02 / 10000) * 10000;
  assert.equal(r.estimate, expected);
  assert.equal(r.confidence, "low");
});

test("comparables: weighted median beats baseline with >=3 deals", () => {
  const now = new Date("2026-12-27");
  const deals = Array.from({ length: 12 }, (_, i) => ({
    date: "2026-06-01", price: 2400000 + i * 10000, sqm: 100, rooms: 4,
    street: "הרצל", houseNumber: 90 + i, distanceM: 300, propertyType: "דירה",
  }));
  const r = estimateApartment(base, deals, now);
  assert.equal(r.kind, "comparables");
  assert.equal(r.comparablesUsed, 12);
  assert.equal(r.confidence, "high");
  assert.ok(r.low < r.estimate && r.estimate < r.high);
});

test("unknown city without deals returns none, no invented number", () => {
  const r = estimateApartment({ ...base, city: "עיר לא קיימת" }, []);
  assert.equal(r.kind, "none");
  assert.equal(r.estimate, null);
});

test("no elevator, high floor is penalized; renovated old building halved", () => {
  const adj = adjustmentsFor({
    ...base, elevator: false, floor: 5, yearBuilt: 1970, condition: "renovated",
  });
  assert.ok(adj.some((a) => a.pct === -6));
  assert.ok(adj.some((a) => a.pct === -1)); // Math.round(-3/2)
});

test("scoreDeals filters junk and duplicates", () => {
  const now = new Date("2026-12-27");
  const good = { date: "2026-01-01", price: 2000000, sqm: 90, rooms: 4, propertyType: "דירה" };
  const scored = scoreDeals([
    good, { ...good },
    { date: "2026-01-01", price: 500000, sqm: 90, propertyType: "חנות" },
    { date: "2010-01-01", price: 900000, sqm: 90, propertyType: "דירה" },
  ], base, now);
  assert.equal(scored.length, 1);
});
