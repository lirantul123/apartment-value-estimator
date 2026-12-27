# Apartment Value Estimator (Israel)

Estimates what an apartment in Israel is worth, from real comparable
transactions plus hedonic adjustments. Zero dependencies, no LLM tokens.
Node 18+.

## Run

```bash
# City-baseline estimate only
node estimator.mjs --city רחובות --sqm 100 --rooms 4 --floor 3 \
  --total-floors 8 --parking 1 --elevator --balcony --mamad \
  --year 2010 --condition good

# With real comparable transactions from your own file
node estimator.mjs --city רחובות --sqm 100 --rooms 4 --floor 3 \
  --parking 1 --elevator --balcony --mamad --year 2010 \
  --comparables deals.example.json

node --test
```

`--condition`: `renovated` / `good` / `needs_renovation`.
`--type`: `apartment` / `garden` / `penthouse`.
City names are Hebrew keys in the baseline table (e.g. `רחובות` = Rehovot).

## How it calculates

```
estimate = pricePerSqm × sqm × Π(1 + adjustmentPct/100)   (rounded to ₪10k)
```

`pricePerSqm` is the weighted median of comparable transactions you supply
(at least 3 after filtering), otherwise an embedded city baseline.
A deal's weight decays with age (18-month half-life), room-count difference,
size difference, and distance. Outliers are trimmed to 0.55–1.8× the median.
The range comes from weighted quartiles with a ±6% floor
(±12% for the city baseline).

Adjustment coefficients: parking −2% / +2.5 / +4.5 / +6 / +7 / +8,
elevator +1.5%, no elevator on floor 3–4 −4% and floor 5+ −6%,
balcony / mamad (safe room) +1.5% each, renovated +5%,
needs renovation −6%, building age +4% / +2% / 0% / −3%,
garden apartment +6%, penthouse +10%.
Room count has no direct coefficient; it only weights comparables.

## Limitations, honestly

- The coefficients are a hand-written heuristic, **not trained on data**.
  There is no regression here.
- Double-counting risk: comparable prices already reflect those apartments'
  parking/elevator/balcony, and the factor is applied on top.
- The baseline table is a dated snapshot (Israel Tax Authority transaction
  register, summarized by Semerenko Group, 12 months to 2026-09-17) and
  covers only verified cities: Rehovot, Tel Aviv-Yafo, Haifa.
  Add cities only from a sourced, dated table. Do not invent numbers.
- This code does not fetch transactions. The government Govmap API is
  reCAPTCHA-gated and bulk download of the register is currently restricted;
  do not circumvent that. Feed it deals you obtained legitimately,
  in the format of `deals.example.json` (illustrative values, not real deals).
- Estimate only — not a formal appraisal (לא שומת מקרקעין).

## Next step toward a real model

1. Obtain a legitimate transaction dataset with price, sqm, rooms, floor,
   parking, elevator, year built, location, and date.
2. Train a regression on log(price) or gradient boosting, validate by
   time and city, and measure MAPE on unseen transactions.
3. Replace `adjustmentsFor` with the learned coefficients, same interface.
