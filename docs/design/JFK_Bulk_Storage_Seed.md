# JetBlue JFK — uplift from own bulk storage (seed, 10 Dec 2026)

About one JFK departure in ten (27 of 266, 24–26 Sep 2026) is now fuelled from JetBlue's own
stock at the JFK fuel farm. The other 239 are unchanged: purchase order, goods receipt and
a fuel invoice from the supplier.

| | Supplier uplift (90%) | Own bulk storage (10%) |
|---|---|---|
| Order `fuel_supply_source` | `SUPPLIER` | `BULK`. No supplier, no contract, no PO |
| S/4 document | PO 45003… / GR 50003… | STO 4800310nnn, GI 4900310nnn (mvt 351), GR 5000310nnn (mvt 101), FI 5100310nnn |
| Ticket `uplift_source` | `SUPPLIER` | `BULK`, tank farm `JFK-BULK` |
| Fuel invoice | Shell / WFS | **none**. The fuel line was removed from the supplier invoice |
| Into-plane invoice | Allied Aviation Services | Allied Aviation Services (unchanged) |

## Flight arrangement and documents on screen

- **Flight-level mapping.** Each of the 27 flights has a one-day FLIGHT_SUPPLIER_MAP row:
  self-supplied (own fuel, so no supplier and no contract), with Allied as the into-plane agent.
  The flight page therefore shows "Own - Fuel Farm" on that date. The station map still
  names WFS as the JFK default.
  - Eleven of these flight numbers already had an open-ended flight row from the October
    migration. That row now ends the day before and resumes the day after, so the other days
    still show Shell.
- **Bought uplifts show their PO and GR on the ticket.** The 237 JFK supplier tickets now carry
  the PO, PO item, contract and GR already on their order and delivery. Their STO and GI are
  blank. The bulk tickets carry the STO, GI and GR, and no PO.

## Master data added

- **Tank farm** `JFK-BULK` (STORAGE_LOCATION, type BULK): plant **B6JT**, storage location
  **TK01**, about 5,000,000 L (4,000,000 kg).
- **Plants** (T001W): **B6JF** JFK Station, **B6JT** JFK Fuel Farm. B6JF is JFK's plant on
  MASTER_AIRPORTS, so the tracker shows a receiving plant.
- **Cost centre** (COST_CENTER_MAPPING): JFK → company JB01, cost centre FUELJFK, profit
  centre PC-B6-NYC.
- **Into-plane rates** (MASTER_CONTRACTS.service_rate, a new column): Allied 0.0165,
  Swissport 0.0140, Menzies 0.0120 USD/L; LIS 0.0140 and OPO 0.0155 EUR/L. These are
  **assumed** rates, the same ones the into-plane invoices were seeded at.

## Exceptions included on purpose

Four of the 27 rows have a missing document, so the tracker has something to show. Judged as at
27 Sep 12:00 UTC:

| Order | Flight | What happened | Tracker |
|---|---|---|---|
| FO-JFK-20260924-022, -086 | B61107, B6283 | GI posted, GR not posted | GI_POSTED, amber |
| FO-JFK-20260925-038 | B6225 | GI posted, GR not posted | GI_POSTED, amber |
| FO-JFK-20260924-056 | B61256 | S/4 refused the GI (M7 021 deficit in B6JT/TK01) | ERROR, red |

On a stock transport order the goods issue proves the uplift, so Allied's lines for the three
GI-only flights pass. Only B61256 fails **INV466** ("no goods issue against stock transport
order ..."), so ITP-ALLIED-JFK-20260924 is gated on one line, and -20260925 and -20260926 are clear.

## Own-stock tickets

- **Numbering.** The 27 bulk tickets are numbered `JFK-FF-<digits>`, with the fuel farm's dispatch
  note `B6JT-DN-<digits>` as the reference. They keep the digits of the supplier number they
  replaced. Allied's invoice lines and the tails' valuation batch references use the same numbers.
- **Fuel supplier.** It reads "Own - Fuel Farm" with no vendor number.
- **Station.** Every JFK B6 ticket shows station JFK.

## Regenerating

```bash
python3 tools/seed-jfk-bulk-storage.py --write   # orders, tickets, invoices, master data
node tools/seed-idr-rule-status.js --write        # verdicts, exceptions, counters, match status
node tools/seed-sto-tracker.js --write            # tracker rows, by running the derivation
```

Run them in that order. The last two do not write rows by hand: they run the computation
and export what it produces. `FS_SEED_NOW` changes the moment the tracker is judged
against. **Refresh all** in the app re-judges every row against today, and from today
the 23 green rows turn amber, because a September into-plane accrual is still open.

## Flight designation shows only the arrangement on the flight date (10 Dec 2026)

`FLIGHT_SCHEDULE.designation` now filters by `valid_from`/`valid_to` against `flight_date`.
All 27 own-fuel flights show one row — **Own - Fuel Farm**. The same flight number on other
days still shows its supplier (e.g. B6115 on 25 Sep → Shell). Needs a redeploy (schema change).
