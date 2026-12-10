#!/usr/bin/env python3
"""
JetBlue at JFK: about one uplift in ten drawn from the airline's OWN bulk
storage, seeded over the existing 23-26 September 2026 operation.

    python3 tools/seed-jfk-bulk-storage.py [--write]

Without --write it reports what it would change and writes nothing.

WHAT THE BUSINESS ASKED FOR (10 Dec 2026). JetBlue holds stock at the JFK fuel
farm. Roughly 10% of the flights departing JFK are fuelled from it: the fuel
is already the airline's, so it moves on a STOCK TRANSPORT ORDER - a goods
issue (351) out of the tank-farm plant and a goods receipt (101) to expense at
the station - and the only invoice is the into-plane agent's, for the
service. The other 90% stay as they are: purchase order, goods receipt and a
supplier fuel invoice.

WHAT THIS CHANGES, AND WHY EACH PIECE IS NEEDED

  master data   JFK-BULK tank farm (STORAGE_LOCATION, type BULK, plant B6JT,
                storage location TK01); plants B6JF (station) and B6JT (tank
                farm); B6JF as JFK's plant on MASTER_AIRPORTS, which is where
                the tracker reads the receiving plant; the JFK cost centre on
                COST_CENTER_MAPPING; and the handling rate on the five
                into-plane contracts (MASTER_CONTRACTS.service_rate), which is
                what the invoice price check and the into-plane accrual read.

  orders        fuel_supply_source BULK, supplier and contract cleared (the
                order service clears them the same way), no purchase order,
                an STO number and its S/4 status. Every other order is written
                as SUPPLIER explicitly, because a CSV column with an empty
                value loads as NULL and not as the column default.

  tickets       uplift_source BULK on the JFK-BULK tank farm, the STO copied
                down, the goods issue, the goods receipt and its accounting
                document - or, on a handful, the documents a real day leaves
                missing (see MIX). No purchase order, no supplier contract.

  deliveries    the goods receipt the delivery shows is the STO's, not the
                simulated purchase-order receipt.

  invoices      the FUEL line for each of these tickets is taken off the fuel
                supplier's invoice - nothing was bought from the supplier -
                and that invoice's totals and stated line count follow. The
                into-plane line on the agent's invoice stays: the agent still
                put the fuel in the wing.

WHAT IT DOES NOT DO. Quantities, rates and ROB ledger values are untouched:
the uplift is valued at the rate already on the ticket, which is the tank's
issue value for this purpose, so every downstream balance stays as it was.
The verdicts, exceptions, counters and match status on the invoices, and the
STO tracker rows, are NOT written here - they are the computation's output
and are produced by running it: tools/seed-idr-rule-status.js --write, then
tools/seed-sto-tracker.js --write.
"""
import csv, io, os, sys, uuid
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'db', 'data')
WRITE = '--write' in sys.argv

NS = uuid.UUID('6b1c2f4e-0a7d-4e3b-9c55-3d2f8e1a9b40')
uid = lambda *parts: str(uuid.uuid5(NS, '|'.join(parts)))

STAMP = '2026-12-10T00:00:00Z'
BY = 'SEED_JFK_BULK'

JFK_AIRPORT = 'cee706fa-bd55-5699-bb00-e0f071e69e6d'
ALLIED = '953e6b5c-2942-55fd-9354-1bf931d13584'
ALLIED_CONTRACT = '037e6bdc-9009-5bd8-aa67-ced5cdc158fd'
STATION_PLANT, FARM_PLANT, FARM_SLOC = 'B6JF', 'B6JT', 'TK01'
TANK_CODE = 'JFK-BULK'
TANK_ID = uid('STORAGE_LOCATION', TANK_CODE)
COMPANY = 'JB01'

# The handling rates the into-plane invoices were seeded at (tools/seed-into-plane.js
# and the TAP build). ASSUMED industry figures, not negotiated terms - the
# contracts carry them so the check has a reference, and their notes say so.
SERVICE_RATES = {
    'B6-ITP-ALLIED-2026': '0.0165',
    'B6-ITP-SWISSP-2026': '0.0140',
    'B6-ITP-MENZUS-2026': '0.0120',
    'TP-LISITP01-2026-EUR': '0.0140',
    'TP-OPOITP01-2026-EUR': '0.0155',
}

TARGET_SHARE = 0.10

# ---------------------------------------------------------------------------
# csv - the files' own format, kept byte for byte where nothing changes
# ---------------------------------------------------------------------------
class Table:
    def __init__(self, name):
        self.name = name
        self.path = os.path.join(DATA, f'fuelsphere-{name}.csv')
        raw = open(self.path, encoding='utf-8', newline='').read()
        self.bom = raw.startswith('﻿')
        body = raw.lstrip('﻿')
        self.eol = '\r\n' if '\r\n' in body else '\n'
        self.trailing = body.endswith(self.eol)
        rows = list(csv.reader(io.StringIO(body, newline=''), delimiter=';'))
        self.cols = rows[0]
        self.rows = [dict(zip(self.cols, r + [''] * (len(self.cols) - len(r)))) for r in rows[1:] if r]
        self.dirty = False

    def add_column(self, col, default=''):
        if col not in self.cols:
            self.cols.append(col)
            for r in self.rows:
                r[col] = default
            self.dirty = True

    def save(self):
        if not self.dirty:
            return
        out = io.StringIO()
        w = csv.writer(out, delimiter=';', quotechar='"', quoting=csv.QUOTE_MINIMAL, lineterminator=self.eol)
        w.writerow(self.cols)
        for r in self.rows:
            w.writerow([r.get(c, '') for c in self.cols])
        text = out.getvalue()
        if not self.trailing:
            text = text[:-len(self.eol)]
        if WRITE:
            with open(self.path, 'w', encoding='utf-8', newline='') as fh:
                fh.write(('﻿' if self.bom else '') + text)
        print(f'  {"wrote" if WRITE else "would write"} {os.path.relpath(self.path, ROOT)} ({len(self.rows)} rows)')


def upsert(t, key, row):
    """Replace the row with this key, or append it - so a re-run is idempotent."""
    for i, r in enumerate(t.rows):
        if r.get(key) == row[key]:
            merged = {**r, **row}
            if merged != r:
                t.rows[i] = merged
                t.dirty = True
            return
    t.rows.append({c: row.get(c, '') for c in t.cols})
    t.dirty = True


def money(v):
    return f'{v:.2f}'


# ---------------------------------------------------------------------------
# load
# ---------------------------------------------------------------------------
T = {n: Table(n) for n in ['MASTER_AIRPORTS', 'T001W_PLANT', 'STORAGE_LOCATION', 'COST_CENTER_MAPPING',
                           'MASTER_CONTRACTS', 'FLIGHT_SCHEDULE', 'FUEL_ORDERS', 'FUEL_TICKETS',
                           'FUEL_DELIVERIES', 'INVOICES', 'INVOICE_ITEMS', 'FLIGHT_SUPPLIER_MAP',
                           'FUEL_STOCK_MOVEMENT_LEDGER', 'FUEL_STOCK_BALANCE']}

# ---------------------------------------------------------------------------
# master data
# ---------------------------------------------------------------------------
print('master data')
for r in T['MASTER_AIRPORTS'].rows:
    if r['ID'] == JFK_AIRPORT and r['s4_plant_code'] != STATION_PLANT:
        r['s4_plant_code'] = STATION_PLANT
        r['modified_at'], r['modified_by'] = STAMP, BY
        T['MASTER_AIRPORTS'].dirty = True

upsert(T['T001W_PLANT'], 'werks', dict(werks=STATION_PLANT, name1='JFK Station - JetBlue', stras='JFK International Airport',
                                      ort01='Jamaica', land1_land1='US', regio='NY', pstlz='11430', spras='E', is_active='true'))
# name1 IS T001W-NAME1, String(30) - the real SAP width, not an arbitrary one.
# 'JFK Fuel Farm - JetBlue bulk storage' is 36 and FAILED THE HDI IMPORT on
# 10 Dec 2026 with "Database error 274: inserted value too large for column",
# which cancelled the remaining import jobs and failed the whole deploy. SQLite
# enforces no string length, so it passed every local build and harness first.
# That the tank is bulk storage is already carried by STORAGE_LOCATION.
upsert(T['T001W_PLANT'], 'werks', dict(werks=FARM_PLANT, name1='JFK Fuel Farm - JetBlue', stras='JFK Fuel Farm, Building 89',
                                      ort01='Jamaica', land1_land1='US', regio='NY', pstlz='11430', spras='E', is_active='true'))

upsert(T['STORAGE_LOCATION'], 'ID', dict(
    ID=TANK_ID, code=TANK_CODE,
    description='Bulk storage - JetBlue own stock at the JFK fuel farm, issued on a stock transport order',
    airport_ID=JFK_AIRPORT, station_code='JFK', location_type='BULK', capacity_kg='4000000.00',
    s4_plant_code=FARM_PLANT, s4_storage_location=FARM_SLOC, valid_from='2026-01-01', valid_to='',
    is_active='true',
    notes='DEMO CONFIGURATION, 10 Dec 2026. About 5,000,000 L of Jet A held in tank-farm plant B6JT; '
          'roughly one JFK departure in ten is fuelled from it on a stock transport order (GI 351 / GR 101).',
    created_at=STAMP, created_by=BY, modified_at=STAMP, modified_by=BY))

upsert(T['COST_CENTER_MAPPING'], 'ID', dict(
    ID=uid('COST_CENTER_MAPPING', 'JFK'), airport_ID=JFK_AIRPORT, airport_code='JFK', company_code=COMPANY,
    cost_center='FUELJFK', cost_center_name='JFK Fuel - aircraft uplift', profit_center='PC-B6-NYC',
    profit_center_name='JetBlue New York', effective_from='2026-01-01', effective_to='', priority='100',
    is_active='true', created_at=STAMP, created_by=BY, modified_at=STAMP, modified_by=BY))

mc = T['MASTER_CONTRACTS']
mc.add_column('service_rate')
for r in mc.rows:
    rate = SERVICE_RATES.get(r['contract_number'])
    if rate and r['service_rate'] != rate:
        r['service_rate'] = rate
        r['modified_at'], r['modified_by'] = STAMP, BY
        mc.dirty = True

# ---------------------------------------------------------------------------
# which uplifts
# ---------------------------------------------------------------------------
flights = {f['ID']: f for f in T['FLIGHT_SCHEDULE'].rows}
orders = T['FUEL_ORDERS']
tickets = T['FUEL_TICKETS']
items = T['INVOICE_ITEMS']
invoices = {i['ID']: i for i in T['INVOICES'].rows}

ticket_of = {t['order_ID']: t for t in tickets.rows if t['order_ID']}
lines_of = defaultdict(list)
for it in items.rows:
    if it['ticket_ID']:
        lines_of[it['ticket_ID']].append(it)

jfk_departures = [f for f in flights.values() if f['airline_code'] == 'B6' and f['origin_airport'] == 'JFK']
already = [o for o in orders.rows if o.get('fuel_supply_source') == 'BULK' and o['station_code'] == 'JFK']


def eligible(o):
    """A baseline JFK departure, completed, one ticket, billed once for fuel and once for handling,
    whose ticket agrees with its order within 1% - so the bulk rows read as normal days, and the
    exceptions in MIX are the only ones on the board."""
    f = flights.get(o['flight_ID'])
    if not f or f['airline_code'] != 'B6' or f['origin_airport'] != 'JFK':
        return False
    if o['status'] != 'Completed' or o['created_by'] != 'SEED_B6_ADSB':
        return False
    t = ticket_of.get(o['ID'])
    if not t:
        return False
    kinds = Counter(l['charge_type'] for l in lines_of[t['ID']])
    if kinds != Counter({'FUEL': 1, 'INTO_PLANE': 1}):
        return False
    fuel_inv = invoices[[l for l in lines_of[t['ID']] if l['charge_type'] == 'FUEL'][0]['invoice_ID']]
    if fuel_inv['created_by'] != 'SEED_B6_ADSB':
        return False
    q, oq = float(t['quantity']), float(o['ordered_quantity'])
    return abs(q - oq) / oq <= 0.01


if already:
    chosen = sorted(already, key=lambda o: (o['requested_date'], o['requested_time'], o['order_number']))
    print(f'{len(chosen)} JFK order(s) already supplied from bulk storage - re-applying to the same set')
else:
    pool = sorted([o for o in orders.rows if eligible(o)],
                  key=lambda o: (o['requested_date'], o['requested_time'], o['order_number']))
    n = round(len(jfk_departures) * TARGET_SHARE)
    step = len(pool) / n
    chosen = [pool[int(i * step + step / 2)] for i in range(n)]
    print(f'{len(jfk_departures)} B6 departures from JFK; {len(pool)} eligible; {n} chosen ({TARGET_SHARE:.0%})')

# THE MIX. A board where every row is complete teaches nothing, and a real
# week at a tank farm leaves a few documents behind. By position in the
# chosen set, so the same orders carry the same story on every run:
#   GI_ONLY   goods issue posted, goods receipt not  -> stock in transit
#   ERROR     goods issue refused by S/4             -> the message is kept
# everything else: STO, GI and GR all posted.
# Index 15 (B6225, 25 Sep) was TICKETED - nothing posted - until 10 Dec 2026,
# when the goods issue was posted so that only the refused goods issue
# (B61256) holds an into-plane invoice back.
MIX = {3: 'GI_ONLY', 11: 'GI_ONLY', 15: 'GI_ONLY', 7: 'ERROR'}

# ---------------------------------------------------------------------------
# orders, tickets, deliveries
# ---------------------------------------------------------------------------
orders.add_column('fuel_supply_source', 'SUPPLIER')
for c in ('s4_sto_number', 's4_sto_item', 'sto_status'):
    orders.add_column(c)
for r in orders.rows:
    if not r['fuel_supply_source']:
        r['fuel_supply_source'] = 'SUPPLIER'
        orders.dirty = True

tickets.add_column('uplift_source', 'SUPPLIER')
tickets.add_column('station_code')
for c in ('storage_location_ID', 'storage_location_code', 's4_sto_number', 's4_sto_item',
          's4_gi_number', 's4_gi_year', 's4_gr_accounting_doc'):
    tickets.add_column(c)
for r in tickets.rows:
    if not r['uplift_source']:
        r['uplift_source'] = 'SUPPLIER'
        tickets.dirty = True

deliveries = {d['order_ID']: d for d in T['FUEL_DELIVERIES'].rows}
ordr = {o['ID']: o for o in orders.rows}

removed_lines = []
stories = Counter()
for i, o in enumerate(chosen):
    story = MIX.get(i, 'POSTED')
    stories[story] += 1
    t = ticket_of[o['ID']]
    seq = f'{i + 1:03d}'
    sto, gi, gr, acc = f'4800310{seq}', f'4900310{seq}', f'5000310{seq}', f'5100310{seq}'
    when = t['delivery_timestamp']
    day = when[:10]

    note = (f'UPLIFT FROM OWN BULK STORAGE: issued out of {TANK_CODE} (plant {FARM_PLANT} / {FARM_SLOC}) on '
            f'stock transport order {sto} - no purchase order and no fuel invoice; Allied Aviation Services '
            f'bills the into-plane service. Seeded {STAMP[:10]}.')
    o.update(fuel_supply_source='BULK', supplier_ID='', contract_ID='', s4_po_number='', s4_po_item='',
             s4_sto_number=sto, s4_sto_item='00010',
             sto_status='IN_PROGRESS' if story in ('GI_ONLY', 'ERROR', 'TICKETED') else 'COMPLETED',
             into_plane_agent_ID=ALLIED, into_plane_contract_ID=ALLIED_CONTRACT,
             # A re-run keeps the original order note after the marker.
             notes=(f'{note} {o["notes"].split(" Seeded " + STAMP[:10] + ". ", 1)[1]}'
                    if o['notes'].startswith('UPLIFT FROM OWN BULK') and (' Seeded ' + STAMP[:10] + '. ') in o['notes']
                    else o['notes'] if o['notes'].startswith('UPLIFT FROM OWN BULK')
                    else f'{note} {o["notes"]}'),
             modified_at=STAMP, modified_by=BY)

    t.update(uplift_source='BULK', storage_location_ID=TANK_ID, storage_location_code=TANK_CODE,
             s4_contract_number='', s4_po_number='', s4_po_item='', s4_po_quantity='', s4_po_unit='',
             s4_sto_number=sto, s4_sto_item='00010',
             s4_gi_number='', s4_gi_year='', s4_gr_number='', s4_gr_year='', s4_gr_accounting_doc='',
             s4_posting_status='', s4_posting_message='', s4_posted_at='', s4_fi_posting_date='',
             modified_at=STAMP, modified_by=BY)
    if story in ('POSTED', 'GI_ONLY'):
        t.update(s4_gi_number=gi, s4_gi_year=day[:4], s4_posting_status='S', s4_posted_at=when, s4_fi_posting_date=day)
    if story == 'POSTED':
        t.update(s4_gr_number=gr, s4_gr_year=day[:4], s4_gr_accounting_doc=acc)
    if story == 'ERROR':
        t.update(s4_posting_status='E', s4_posted_at=when,
                 s4_posting_message=(f'M7 021 Deficit of SL Unrestricted-use {float(t["quantity"]):,.0f} L : '
                                     f'JET-A {FARM_PLANT} {FARM_SLOC} - goods issue against STO {sto} not posted'))

    d = deliveries.get(o['ID'])
    if d:
        d.update(s4_gr_number=gr if story == 'POSTED' else '', s4_gr_year=day[:4] if story == 'POSTED' else '',
                 s4_gr_item='0001' if story == 'POSTED' else '', modified_at=STAMP, modified_by=BY)

    for l in lines_of[t['ID']]:
        if l['charge_type'] == 'FUEL':
            removed_lines.append(l)

orders.dirty = tickets.dirty = T['FUEL_DELIVERIES'].dirty = True

# ---------------------------------------------------------------------------
# the fuel supplier's invoices lose the lines for fuel it never sold
# ---------------------------------------------------------------------------
gone = {l['ID'] for l in removed_lines}
if gone:
    items.rows = [l for l in items.rows if l['ID'] not in gone]
    items.dirty = True
by_inv = defaultdict(list)
for l in items.rows:
    by_inv[l['invoice_ID']].append(l)
touched = Counter(l['invoice_ID'] for l in removed_lines)
for inv_id, n in touched.items():
    inv = invoices[inv_id]
    lines = by_inv[inv_id]
    net = sum(float(l['net_amount'] or 0) for l in lines)
    tax = sum(float(l['tax_amount'] or 0) for l in lines)
    inv.update(net_amount=money(net), tax_amount=money(tax), gross_amount=money(net + tax),
               stated_net_amount=money(net), stated_gross_amount=money(net + tax),
               stated_line_count=str(len(lines)), modified_at=STAMP, modified_by=BY)
    marker = ' Uplifts fuelled from JetBlue’s own JFK bulk storage are not on this invoice (10 Dec 2026).'
    if marker.strip() not in inv['notes']:
        inv['notes'] += marker
    T['INVOICES'].dirty = True
    print(f'  {inv["invoice_number"]}: {n} fuel line(s) removed, {len(lines)} remain, net {money(net)}')


# ---------------------------------------------------------------------------
# own-stock tickets are numbered as own stock, and every JFK ticket names JFK
# ---------------------------------------------------------------------------
# A BULK TICKET CARRIED THE SUPPLIER'S NUMBER - "WFS-JFK-403918" beside "Fuel
# source: Own - Fuel Farm" - because the uplift was reassigned from a supplier
# after the ticket was seeded. The fuel farm issues its own delivery ticket,
# so the 27 are renumbered JFK-FF-<digits> (fuel farm), with the farm's
# dispatch note B6JT-DN-<digits> as the reference, and every place that
# quotes the number follows: the agent's invoice line (number and text) and
# the batch reference of the tail's valuation layers. The digits are kept so
# the old and new numbers can be matched by eye.
#
# THE STATION, because the ticket's Station field was blank on every JFK
# ticket: the column is only derived on capture, and seeded rows predate it.
import re as _re
renum = {}
for t in tickets.rows:
    o = ordr.get(t['order_ID']) if t['order_ID'] else None
    if o and o['station_code'] == 'JFK' and flights.get(o['flight_ID'], {}).get('airline_code') == 'B6':
        if t['station_code'] != 'JFK':
            t['station_code'] = 'JFK'
    if t['uplift_source'] != 'BULK':
        continue
    m = _re.match(r'^(?:WFS|SHL)-JFK-(\d+)$', t['ticket_number'])
    if m:
        new = f'JFK-FF-{m.group(1)}'
        renum[t['ticket_number']] = new
        t.update(ticket_number=new, supplier_ticket_ref=f'B6JT-DN-{m.group(1)}')
for it in items.rows:
    old = it['ticket_number']
    if old in renum:
        it['ticket_number'] = renum[old]
        it['description'] = it['description'].replace(old, renum[old])
        items.dirty = True
for name in ('FUEL_STOCK_MOVEMENT_LEDGER', 'FUEL_STOCK_BALANCE'):
    for r in T[name].rows:
        if r.get('batch_ref') in renum:
            r['batch_ref'] = renum[r['batch_ref']]
            T[name].dirty = True
print(f'{len(renum)} own-stock ticket(s) renumbered JFK-FF-*')

# ---------------------------------------------------------------------------
# the other JFK uplifts: the ticket shows the PO and GR it was bought on
# ---------------------------------------------------------------------------
# A BOUGHT UPLIFT SHOULD READ AS ONE ON ITS TICKET. The purchase order sits on
# the order and the goods receipt on the delivery, and no seeded ticket carried
# either - so a JFK ticket bought from WFS showed blank PO and GR fields beside
# a bulk-storage ticket showing its STO, GI and GR. The ticket's own fields are
# where s4-fuel-posting writes them, and the invoice resolution prefers them,
# so they are copied down here, unchanged in value. The STO fields stay blank:
# nothing moved between plants.
contract_s4 = {c['ID']: c['s4_contract_number'] for c in mc.rows}
bought = 0
for t in tickets.rows:
    o = next((x for x in [ordr.get(t['order_ID'])] if x), None) if t['order_ID'] else None
    if not o or o['station_code'] != 'JFK' or o.get('fuel_supply_source') != 'SUPPLIER':
        continue
    f = flights.get(o['flight_ID'])
    if not f or f['airline_code'] != 'B6' or not o['s4_po_number']:
        continue
    d = deliveries.get(o['ID'])
    when = t['delivery_timestamp']
    t.update(s4_po_number=o['s4_po_number'], s4_po_item=o['s4_po_item'] or '00010',
             s4_po_quantity=t['quantity'], s4_po_unit=t['uom_code'] or 'LTR',
             s4_contract_number=contract_s4.get(o['contract_ID'], '') or '',
             s4_gr_number=(d or {}).get('s4_gr_number', '') or '',
             s4_gr_year=((d or {}).get('s4_gr_year') or when[:4]) if (d or {}).get('s4_gr_number') else '',
             s4_sto_number='', s4_sto_item='', s4_gi_number='', s4_gi_year='',
             s4_posting_status='S', s4_posted_at=when, s4_fi_posting_date=when[:10])
    bought += 1
print(f'{bought} JFK supplier ticket(s) now carry their PO and GR')

# ---------------------------------------------------------------------------
# the flight's own arrangement says the same thing as its order
# ---------------------------------------------------------------------------
# WITHOUT THIS THE FLIGHT PAGE CONTRADICTS THE ORDER. The station map still
# names World Fuel Services as JFK's default - correctly, nine uplifts in ten
# are bought - so a flight with no flight-level row shows WFS as its supplier
# while its order says "Bulk storage location". A flight-level row is the
# override the table exists for: self_supplied (our own fuel, no vendor, so no
# supplier and no contract - CAR415) with Allied still driving the truck,
# which is what Allied's invoice says.
#
# ONE DAY WIDE. A flight number recurs every day it flies and the other days
# are bought from the supplier, so the row is valid on the flight date only.
# Eleven of these flight numbers already carry an open-ended flight row from
# the October migration; an overlapping second row would be refused at save
# (CAR404) and would tie in the resolver, which then answers nothing. So the
# migrated row is split around the day: it ends the day before, the
# self-supplied row covers the day, and a copy of the migrated row resumes the
# day after.
import datetime as _dt
fsm = T['FLIGHT_SUPPLIER_MAP']
fsm.add_column('self_supplied', 'false')
fsm.add_column('into_plane_contract_line_item')
for r in fsm.rows:
    if not r['self_supplied']:
        r['self_supplied'] = 'false'
day_of = lambda d: _dt.date.fromisoformat(d)
iso = lambda d: d.isoformat()
for o in chosen:
    f = flights[o['flight_ID']]
    fn, d = f['flight_number'], day_of(f['flight_date'])
    self_id = uid('FLIGHT_SUPPLIER_MAP', 'SELF', fn, iso(d))
    for r in [r for r in fsm.rows if r['flight_number'] == fn and r['airport_ID'] == JFK_AIRPORT
              and r['carrier_carrier_code'] == 'B6' and r['ID'] != self_id
              and r['created_by'] != BY + '_RESUME']:
        start = day_of(r['valid_from']) if r['valid_from'] else None
        end = day_of(r['valid_to']) if r['valid_to'] else None
        if (start and start > d) or (end and end < d):
            continue                                   # does not cover the day
        resume = dict(r, ID=uid('FLIGHT_SUPPLIER_MAP', 'RESUME', r['ID'], iso(d)),
                      valid_from=iso(d + _dt.timedelta(days=1)), valid_to=r['valid_to'],
                      created_at=STAMP, created_by=BY + '_RESUME', modified_at=STAMP, modified_by=BY,
                      notes=f'Resumes {r["notes"].rstrip(".")} after the self-supplied uplift of {iso(d)}.')
        r.update(valid_to=iso(d - _dt.timedelta(days=1)), modified_at=STAMP, modified_by=BY)
        upsert(fsm, 'ID', resume)
    upsert(fsm, 'ID', dict(
        ID=self_id, is_active='true', created_at=STAMP, created_by=BY, modified_at=STAMP, modified_by=BY,
        flight_number=fn, airport_ID=JFK_AIRPORT, carrier_carrier_code='B6',
        supplier_ID='', supplier_performs_uplift='false',
        into_plane_agent_ID=ALLIED, into_plane_contract_ID=ALLIED_CONTRACT, into_plane_contract_line_item='10',
        valid_from=iso(d), valid_to=iso(d), self_fuelled='false', self_supplied='true',
        notes=f'{fn} on {iso(d)} is fuelled from JetBlue\u2019s own JFK bulk storage ({TANK_CODE}) - '
              f'no vendor, stock transport order {o["s4_sto_number"]}; Allied Aviation Services puts it in the wing.'))
fsm.dirty = True

print('\nmix:', dict(stories))
print(f'chosen orders: {", ".join(o["order_number"] for o in chosen[:6])} ...')

print('\nfiles')
for t in T.values():
    t.save()
if not WRITE:
    print('\nDRY RUN - nothing written. Re-run with --write.')
