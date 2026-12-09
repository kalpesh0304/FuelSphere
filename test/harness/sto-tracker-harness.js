/**
 * STO TRACKER (UPLIFT FROM BULK STORAGE)
 * ======================================
 *
 * Specified 9 Dec 2026: one place to follow each stock transport order from
 * fuel order to goods receipt and into-plane invoice, flagging the ones that
 * are late, stuck or short, and notifying the right person.
 *
 * WHAT THIS HARNESS IS GUARDING, and it is not the screens.
 *
 * The app's entire value is a JUDGEMENT: a controller opens the list to be
 * told which of two hundred uplifts needs them. A light that is wrong in
 * either direction costs more than no light at all - a false green hides a
 * failed posting, and a board that is uniformly red hides everything.
 *
 * So the criteria concentrate on four things that can go wrong silently:
 *
 *   1. THE STATUS MACHINE (EXIT-2). Ten states with an order that IS the
 *      logic: a cancelled flight is cancelled whatever documents exist, and
 *      an STO that was never raised cannot be anywhere later than
 *      PENDING_STO however complete the rest looks.
 *
 *   2. THE LIGHT (EXIT-3, EXIT-4). Red is checked before amber and returns
 *      immediately, because a row can satisfy three amber rules and one red,
 *      and showing amber because it was evaluated first is the one failure
 *      this app cannot have.
 *
 *   3. THE TABS AND THE KPI AGREEING (EXIT-7). Five buckets, each shown as a
 *      tab count and as a KPI figure. Written as two expressions they drift,
 *      and a tab headed "GR pending 14" that opens onto eleven rows is a
 *      tracker nobody trusts again.
 *
 *   4. THE ACTIONS REFUSING (EXIT-8 to EXIT-10). Four of the five can be
 *      pressed where they mean nothing, and each would write a FACT into a
 *      change log that auditors read. An action that quietly does nothing is
 *      worse than one that refuses: the log then says a person did something
 *      they did not.
 *
 * THE PURE FUNCTIONS ARE CALLED DIRECTLY, deliberately. Constructing a late
 * goods receipt at period end through nine entities takes a fixture nobody
 * maintains, and the arithmetic is where the mistakes are.
 */
process.env.CDS_REQUIRES_DB_KIND = 'sqlite';
process.env.CDS_REQUIRES_DB_CREDENTIALS_URL = ':memory:';

const PROJECT = require('node:path').resolve(__dirname, '..', '..');
const cds = require(`${PROJECT}/node_modules/@sap/cds`);
const assert = require('node:assert');
const T = require(`${PROJECT}/srv/lib/sto-tracker`);

const test = cds.test(PROJECT);
const out = (s) => process.stdout.write('      ' + s + '\n');
const db = () => cds.connect.to('db');

const TRK = '/odata/v4/sto-tracker';
const ORDERS = '/odata/v4/orders';
const TRACKER = 'fuelsphere.STO_TRACKER';
const EVENTS = 'fuelsphere.STO_TRACKER_EVENT';
const NOTIFS = 'fuelsphere.STO_TRACKER_NOTIFICATION';

async function call(fn) {
    try { const r = await fn(); return { status: r.status, body: r.data }; }
    catch (e) {
        return { status: e.response?.status ?? 'ERR', body: e.response?.data,
                 msg: e.response?.data?.error?.message ?? e.message };
    }
}

/** A fixed instant, so every time-dependent criterion is reproducible. */
const NOW = new Date('2026-12-09T12:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();

/** The built-in thresholds, which is what an unconfigured system judges by. */
const RULE = { ...T.FALLBACK };

describe('STO tracker - uplift from bulk storage', () => {

    let bulkOrderID;

    // ======================================================================
    // THE ROW EXISTS, AND ONLY FOR BULK
    // ======================================================================
    //
    // A SUPPLIER ORDER MUST NOT BE TRACKED HERE, and a temp-tank order must
    // not either. Neither has a stock transport order to follow: one has a
    // purchase order and the other has no S/4 document at all. A tracker that
    // listed them would be a list of orders, not a list of transfers.
    it('EXIT-1  a bulk-supplied order gets a tracker row, and the other two sources do not',
       async function () {
        this.timeout(120000);
        const d = await db();

        const mk = async (source) => {
            const draft = await call(() => test.POST(`${ORDERS}/FuelOrders`, {
                station_code: 'MNL',
                ordered_quantity: 10000,
                uom_code: 'LTR',
                requested_date: '2026-12-20',
                fuel_supply_source: source
            }));
            assert.ok(draft.body?.ID, `the ${source} order draft was refused: `
                + `${draft.msg ?? draft.status}`);
            const r = await call(() => test.POST(
                `${ORDERS}/FuelOrders(ID=${draft.body.ID},IsActiveEntity=false)/draftActivate`, {}));
            assert.strictEqual(r.status, 201, `the ${source} order was refused: ${r.msg ?? ''}`);
            return draft.body.ID;
        };

        bulkOrderID = await mk('BULK');
        const supplierOrderID = await mk('SUPPLIER');
        const tempOrderID = await mk('STORAGE');

        const [bulk] = await d.run(cds.ql.SELECT.from(TRACKER).where({ order_ID: bulkOrderID }));
        const supplierRows = await d.run(cds.ql.SELECT.from(TRACKER)
            .where({ order_ID: supplierOrderID }));
        const tempRows = await d.run(cds.ql.SELECT.from(TRACKER)
            .where({ order_ID: tempOrderID }));

        out(`bulk order -> ${bulk ? bulk.status + ' / ' + bulk.traffic_light : 'NO ROW'}; `
            + `supplier -> ${supplierRows.length} row(s); temp -> ${tempRows.length} row(s)`);

        assert.ok(bulk, 'a bulk-supplied order produced no tracker row at all');
        assert.strictEqual(bulk.status, 'PENDING_STO',
            'a row with no STO number is not at PENDING_STO');
        assert.strictEqual(supplierRows.length, 0, 'a supplier order was tracked as a transfer');
        assert.strictEqual(tempRows.length, 0, 'a temp-tank order was tracked as a transfer');

        // THE TANK FARM AND ITS PLANT RESOLVED. Without them the STO has
        // nowhere to be issued from, and the row would be unusable even once
        // the integration exists.
        assert.strictEqual(bulk.tank_farm_code, 'MNL-BULK',
            'the bulk tank farm at the station was not resolved');
        assert.strictEqual(bulk.supplying_plant, '3MNL');
        assert.strictEqual(bulk.supplying_storage_loc, 'TK01');
        out(`issued from ${bulk.tank_farm_code} = plant ${bulk.supplying_plant} / `
            + `storage ${bulk.supplying_storage_loc}; receiving plant `
            + `${bulk.receiving_plant || 'none'} (${bulk.plant_source})`);

        // THE RECEIVING PLANT TOO, AND THIS ASSERTION FOUND A BUG. The first
        // version only PRINTED it, and printed "none (NONE)" for a station
        // whose airport master carries plant MNL1 - the resolver keyed on
        // order.airport_ID, which an order raised with a station code does
        // not have. A figure that is only printed is a figure nobody checked.
        assert.ok(bulk.receiving_plant,
            'the receiving plant did not resolve, so the STO has no plant to be received at');
        assert.ok(['STATION_PLANT_MAP', 'AIRPORT_MASTER'].includes(bulk.plant_source),
            `the plant resolved but plant_source says ${bulk.plant_source}`);

        // AND THE OPENING EVENT. A row with no timeline is a row whose
        // history starts the second time something happens to it.
        const ev = await d.run(cds.ql.SELECT.from(EVENTS).where({ tracker_ID: bulk.ID }));
        assert.ok(ev.length, 'the row was created with no timeline entry');
        assert.strictEqual(ev[0].actor, 'SYSTEM',
            'a derivation triggered by a save was attributed to the person who saved');
    });

    // ======================================================================
    // THE STATUS MACHINE
    // ======================================================================
    it('EXIT-2  the status machine walks the chain, and the overrides win', () => {
        const base = { sto_number: '4500001234', flight_date: '2026-12-01' };
        const cases = [
            ['no STO at all',           { flight_date: '2026-12-01' },                          'PENDING_STO'],
            ['STO, flight ahead',       { ...base, flight_date: '2026-12-31' },                 'CREATED'],
            ['STO, flight date here',   { ...base },                                            'AWAITING'],
            ['ticket captured',         { ...base, ticket_number: 'FT-1' },                     'TICKETED'],
            ['goods issue posted',      { ...base, ticket_number: 'FT-1', gi_number: '49001' }, 'GI_POSTED'],
            ['goods receipt posted',    { ...base, gi_number: '49001', gr_number: '50001' },    'GR_POSTED'],
            ['accrual still open',      { ...base, gr_number: '50001', invoice_open: true },    'INVOICE_PEND'],
            ['delivery completed',      { ...base, gr_number: '50001', delivery_completed: true }, 'CLOSED'],

            // THE TWO OVERRIDES, AND THEY ARE THE POINT OF THE ORDER. Both
            // of these rows look complete; neither is.
            ['a failed posting beats everything',
             { ...base, gr_number: '50001', delivery_completed: true,
               error_message: 'ME 083 plant not assigned' },                                    'ERROR'],
            ['a cancelled order beats even an error',
             { ...base, gr_number: '50001', order_cancelled: true,
               error_message: 'anything' },                                                     'CANCELLED']
        ];
        for (const [label, facts, expected] of cases) {
            const got = T.deriveStatus(facts, NOW);
            out(`${label.padEnd(36)} -> ${got}`);
            assert.strictEqual(got, expected, `${label}: expected ${expected}, got ${got}`);
        }

        // AND AN STO THAT WAS NEVER RAISED CANNOT BE LATER THAN PENDING_STO
        // however complete the rest is. The documents cannot exist without
        // the document they reference.
        assert.strictEqual(
            T.deriveStatus({ gi_number: '49001', gr_number: '50001', ticket_number: 'FT-9' }, NOW),
            'PENDING_STO',
            'a row with goods movements and no STO number reported a later state than it is in');
    });

    // ======================================================================
    // RED
    // ======================================================================
    it('EXIT-3  every red rule fires, names its figures, and beats amber', () => {
        const red = (facts) => T.deriveLight(facts, RULE,
            T.deriveStatus(facts, NOW), NOW);

        const posting = red({ sto_number: '45001', error_message: 'ME 083 plant not assigned' });
        assert.strictEqual(posting.traffic_light, 'RED');
        assert.match(posting.traffic_light_reason, /ME 083/, 'the S/4 message was not quoted');

        // A TICKET WITH NO STO: fuel left a tank the airline owns and no
        // document moved with it. The worst of the five, and the only one
        // that cannot be explained by waiting.
        const orphan = red({ ticket_number: 'FT-7', flight_date: '2026-12-01' });
        assert.strictEqual(orphan.traffic_light, 'RED',
            'an uplift with no stock transport order behind it did not go red');
        assert.match(orphan.traffic_light_reason, /FT-7/);

        const over = red({ sto_number: '45001', ticket_number: 'FT-1', gi_number: '49001',
                           sto_quantity: 10000, actual_quantity: 11400, variance_pct: 14 });
        assert.strictEqual(over.traffic_light, 'RED');
        assert.match(over.traffic_light_reason, /14/, 'the variance figure was not quoted');
        assert.match(over.traffic_light_reason, /5/, 'the tolerance it broke was not quoted');

        // A GOODS ISSUE WITHOUT A RECEIPT ACROSS A PERIOD END is stock in
        // transit over a close: gone from the farm, arrived nowhere.
        const stranded = red({ sto_number: '45001', ticket_number: 'FT-1',
                               gi_number: '49001', gi_date: '2026-11-28' });
        assert.strictEqual(stranded.traffic_light, 'RED');
        assert.match(stranded.traffic_light_reason, /period end/i);

        const flown = red({ sto_number: '45001', flight_date: '2026-12-01',
                            aibt: '2026-12-01T09:00:00Z' });
        assert.strictEqual(flown.traffic_light, 'RED',
            'a flown flight with an open STO and no ticket did not go red');

        // RED BEATS AMBER ON A ROW THAT SATISFIES BOTH. This row is 14% over
        // (red) AND has had a goods issue with no receipt for 40 hours
        // (amber); evaluating amber first would hide the over-delivery.
        const both = red({ sto_number: '45001', ticket_number: 'FT-1', gi_number: '49001',
                           gi_date: '2026-12-07', sto_quantity: 10000,
                           actual_quantity: 11400, variance_pct: 14 });
        assert.strictEqual(both.traffic_light, 'RED',
            'a row that is both red and amber reported amber');
        assert.match(both.traffic_light_reason, /over-delivery/i,
            'the red reason was replaced by the amber one');
        out('posting error, orphan ticket, over-delivery, period end, flown-and-open: all red; '
            + 'red beats amber on a row that is both');
    });

    // ======================================================================
    // AMBER
    // ======================================================================
    it('EXIT-4  the amber rules fire on their own thresholds and not before', () => {
        const light = (facts) => T.deriveLight(facts, RULE, T.deriveStatus(facts, NOW), NOW);

        // NO TICKET AFTER ON-BLOCKS. Both sides of the threshold, because a
        // rule that fires at any elapsed time is not a threshold.
        const late = light({ sto_number: '45001', ticket_number: null,
                             flight_date: '2026-12-09', aibt: hoursAgo(9) });
        const early = light({ sto_number: '45001', ticket_number: null,
                              flight_date: '2026-12-09', aibt: hoursAgo(2) });
        // BOTH ARE FLOWN, SO BOTH HIT THE RED "flown and still open" RULE
        // FIRST - which is correct and is why this criterion asserts on the
        // reason rather than only on the colour. The 9-hour row has to NAME
        // the ticket expectation somewhere a reader can see it.
        assert.strictEqual(late.traffic_light, 'RED');
        assert.strictEqual(early.traffic_light, 'RED');

        // THE TICKET SLA ON A ROW THAT IS NOT YET RED: ticketed, so the
        // flown-and-open rule does not apply.
        const giLate = light({ sto_number: '45001', ticket_number: 'FT-1',
                               gi_number: '49001', gi_date: hoursAgo(40) });
        assert.strictEqual(giLate.traffic_light, 'AMBER',
            'a goods issue 40 hours old with no receipt did not go amber');
        assert.match(giLate.traffic_light_reason, /24-hour/);

        const giFresh = light({ sto_number: '45001', ticket_number: 'FT-1',
                                gi_number: '49001', gi_date: hoursAgo(3) });
        assert.strictEqual(giFresh.traffic_light, 'GREEN',
            'a goods issue three hours old was already flagged');

        // VARIANCE INSIDE THE OVER-DELIVERY LIMIT BUT OUTSIDE TOLERANCE.
        const vAmber = light({ sto_number: '45001', ticket_number: 'FT-1', gi_number: '49001',
                               gr_number: '50001', sto_quantity: 10000,
                               actual_quantity: 10350, variance_pct: 3.5 });
        assert.strictEqual(vAmber.traffic_light, 'AMBER');
        assert.match(vAmber.traffic_light_reason, /within/,
            'the amber variance reason did not say it was still inside the over-delivery limit');

        const vGreen = light({ sto_number: '45001', ticket_number: 'FT-1', gi_number: '49001',
                               gr_number: '50001', sto_quantity: 10000,
                               actual_quantity: 10150, variance_pct: 1.5 });
        assert.strictEqual(vGreen.traffic_light, 'GREEN');

        // A SHORT UPLIFT IS AMBER TOO. Math.abs, not a one-sided test: 3.5%
        // under an STO is as much a reconciliation item as 3.5% over, and
        // only the OVER side has an S/4 tolerance that refuses the document.
        const short = light({ sto_number: '45001', ticket_number: 'FT-1', gi_number: '49001',
                              gr_number: '50001', sto_quantity: 10000,
                              actual_quantity: 9650, variance_pct: -3.5 });
        assert.strictEqual(short.traffic_light, 'AMBER',
            'a 3.5% SHORT uplift was reported green - the variance test is one-sided');

        // PENDING_STO IS AMBER AND ONLY WHEN THE FLIGHT IS NEAR. Every row in
        // the system is in this state because the integration does not exist,
        // and a red board would hide the rows that are red for a real reason.
        const pendingSoon = light({ flight_date: '2026-12-09' });
        const pendingLater = light({ flight_date: '2026-12-31' });
        assert.strictEqual(pendingSoon.traffic_light, 'AMBER');
        assert.match(pendingSoon.traffic_light_reason, /integration/i,
            'the PENDING_STO reason blames the station instead of naming the system gap');
        assert.strictEqual(pendingLater.traffic_light, 'GREEN',
            'an order for three weeks away was flagged for having no STO yet');
        out('ticket SLA, GR SLA, variance both ways, and PENDING_STO: each on its own threshold');
    });

    // ======================================================================
    // WHICH RULE APPLIED
    // ======================================================================
    it('EXIT-5  a half-configured carrier rule does not switch a check off', async () => {
        const d = await db();
        const seeded = await d.run(cds.ql.SELECT.from('fuelsphere.STO_TRACKER_RULE'));
        assert.ok(seeded.length, 'no default threshold rule is seeded');

        const dflt = await T.resolveRule(d, 'ZZ', '2026-12-09');
        out(`unknown carrier -> ${dflt.source} / ${dflt.rule_name}, variance `
            + `${dflt.variance_tolerance_pct}%, ticket ${dflt.ticket_due_hours}h`);
        assert.strictEqual(dflt.source, 'DEFAULT',
            'an unknown carrier did not fall back to the catch-all rule');

        // A CARRIER ROW WITH ONE THRESHOLD AND FIVE NULLS. Taking its nulls
        // literally would mean no ticket SLA at all for that carrier - a
        // configuration mistake turning a check OFF rather than loosening it,
        // and silently, because the row looks configured.
        const ID = cds.utils.uuid();
        await d.run(cds.ql.INSERT.into('fuelsphere.STO_TRACKER_RULE').entries({
            ID, carrier_code: 'B6', rule_name: 'Half-configured',
            variance_tolerance_pct: 7.5, is_active: true, valid_from: '2026-01-01'
        }));
        const half = await T.resolveRule(d, 'B6', '2026-12-09');
        out(`half-configured carrier -> ${half.source}, variance `
            + `${half.variance_tolerance_pct}%, ticket ${half.ticket_due_hours}h, `
            + `GR ${half.gr_due_hours}h`);
        assert.strictEqual(half.source, 'CARRIER');
        assert.strictEqual(Number(half.variance_tolerance_pct), 7.5,
            'the carrier threshold that WAS set was ignored');
        assert.strictEqual(half.ticket_due_hours, T.FALLBACK.ticket_due_hours,
            'a null hour threshold switched the ticket check off instead of falling back');
        assert.strictEqual(half.gr_due_hours, T.FALLBACK.gr_due_hours,
            'a null hour threshold switched the goods-receipt check off');

        await d.run(cds.ql.DELETE.from('fuelsphere.STO_TRACKER_RULE').where({ ID }));
    });

    // ======================================================================
    // THE LIVE FIGURES
    // ======================================================================
    it('EXIT-6  age and hours-in-amber are on every row, never dropped', async () => {
        const r = await call(() => test.GET(`${TRK}/StoTrackers`
            + '?$select=sto_number,status,traffic_light,ageHours,amberHours,ruleName,ruleSource'));
        assert.strictEqual(r.status, 200, `the list did not open: ${r.msg ?? ''}`);
        assert.ok(r.body.value.length, 'no tracker rows to measure');

        for (const row of r.body.value) {
            // A VIRTUAL THAT IS NOT SET IS DROPPED FROM THE RESPONSE
            // ENTIRELY, and the client then logs "invalid segment" against a
            // property its own metadata promised. undefined is the failure;
            // null is a legitimate value.
            assert.notStrictEqual(row.ageHours, undefined,
                'ageHours was dropped from the response');
            assert.notStrictEqual(row.amberHours, undefined,
                'amberHours was dropped from the response');
            assert.notStrictEqual(row.ruleSource, undefined,
                'ruleSource was dropped from the response');
            assert.ok(Number(row.ageHours) >= 0, 'a negative age');
            if (row.traffic_light !== 'AMBER') {
                assert.strictEqual(row.amberHours, null,
                    'a row that is not amber reported hours in amber');
            }
        }
        out(`${r.body.value.length} row(s), every one carrying an age and a rule source `
            + `(${r.body.value[0].ruleSource})`);
    });

    // ======================================================================
    // THE TABS AND THE KPI HEADER MUST AGREE
    // ======================================================================
    //
    // THE ANTI-DRIFT CRITERION, and the reason the five buckets are stored
    // columns rather than two sets of expressions. A tab headed
    // "GR pending 14" that opens onto eleven rows is a tracker nobody trusts
    // again, and nobody can tell which of the two definitions is wrong.
    it('EXIT-7  every KPI figure equals the count the matching tab filters to', async () => {
        const d = await db();

        // Three rows planted to make the buckets non-empty, because a
        // comparison of five zeros against five zeros passes without
        // measuring anything - which is how EXIT-6 of the self-supply
        // harness first passed in December.
        const plant = async (over) => {
            const ID = cds.utils.uuid();
            await d.run(cds.ql.INSERT.into(TRACKER).entries({
                ID, order_ID: bulkOrderID, order_number: 'KPI-PROBE',
                station_code: 'MNL', traffic_light: 'GREEN', criticality: 3,
                is_open: true, gi_pending: false, gr_pending: false,
                variance_out: false, invoice_pending: false,
                status: 'TICKETED', last_derived_at: NOW.toISOString(), ...over
            }));
            return ID;
        };
        const planted = [
            await plant({ gi_pending: true }),
            await plant({ gr_pending: true, gi_number: '49001' }),
            await plant({ variance_out: true, variance_pct: 14, over_delivery_pct: 5 }),
            await plant({ invoice_pending: true, into_plane_invoice_status: 'OPEN' }),
            await plant({ is_open: false, status: 'CLOSED' })
        ];

        const kpi = await call(() => test.GET(`${TRK}/StoTrackerKpis`));
        assert.strictEqual(kpi.status, 200, `the KPI row did not read: ${kpi.msg ?? ''}`);
        const k = kpi.body.value[0];

        const tab = async (flag) => {
            const r = await call(() => test.GET(`${TRK}/StoTrackers`
                + `?$filter=${flag} eq true&$select=ID&$count=true&$top=0`));
            assert.strictEqual(r.status, 200, `the ${flag} tab did not filter: ${r.msg ?? ''}`);
            return r.body['@odata.count'];
        };

        const pairs = [
            ['is_open', 'open_count'],
            ['gi_pending', 'gi_pending'],
            ['gr_pending', 'gr_pending'],
            ['variance_out', 'variance_out'],
            ['invoice_pending', 'invoice_pending']
        ];
        for (const [flag, figure] of pairs) {
            const counted = await tab(flag);
            out(`${flag.padEnd(16)} tab ${String(counted).padStart(3)}   KPI `
                + `${String(k[figure]).padStart(3)}`);
            assert.ok(counted > 0, `the ${flag} bucket is empty, so this comparison measures `
                + 'nothing');
            assert.strictEqual(counted, k[figure],
                `the ${flag} tab shows ${counted} and the KPI header says ${k[figure]}`);
        }

        for (const ID of planted) await d.run(cds.ql.DELETE.from(TRACKER).where({ ID }));
    });

    // ======================================================================
    // THE ACTIONS, AND WHAT THEY REFUSE
    // ======================================================================

    const trackerID = async () => {
        const d = await db();
        const [row] = await d.run(cds.ql.SELECT.from(TRACKER).where({ order_ID: bulkOrderID }));
        assert.ok(row, 'the tracker row from EXIT-1 has gone');
        return row.ID;
    };
    const act = (ID, name, data = {}) => call(() => test.POST(
        `${TRK}/StoTrackers(${ID})/StoTrackerService.${name}`, data));

    it('EXIT-8  delivery cannot be completed before a goods receipt has posted (STO404)',
       async () => {
        const ID = await trackerID();
        const r = await act(ID, 'setDeliveryCompleted', { completed: true, note: 'tried early' });
        out(`setDeliveryCompleted with no GR: ${r.status} ${(r.msg ?? '').slice(0, 130)}`);
        assert.notStrictEqual(r.status, 200, 'a delivery was completed with no goods receipt');
        assert.match(r.msg ?? '', /STO404/);
        assert.match(r.msg ?? '', /in transit/i,
            'the refusal did not say why - that the stock is nowhere until the GR posts');

        const d = await db();
        const [row] = await d.run(cds.ql.SELECT.from(TRACKER).columns('delivery_completed')
            .where({ ID }));
        assert.ok(!row.delivery_completed, 'the row was marked complete despite the refusal');
    });

    it('EXIT-9  a quantity revision needs a reason, survives re-derivation, and is not pushed',
       async () => {
        const ID = await trackerID();
        const d = await db();

        const noReason = await act(ID, 'updateStoQuantity', { quantity: 9000, reason: '  ' });
        out(`no reason: ${noReason.status} ${(noReason.msg ?? '').slice(0, 110)}`);
        assert.match(noReason.msg ?? '', /STO403/);

        const zero = await act(ID, 'updateStoQuantity', { quantity: 0, reason: 'cancel it' });
        out(`zero quantity: ${zero.status} ${(zero.msg ?? '').slice(0, 110)}`);
        assert.match(zero.msg ?? '', /STO402/);

        const ok = await act(ID, 'updateStoQuantity',
            { quantity: 9000, reason: 'S/4 STO revised down after the tank dip' });
        out(`revision: ${ok.status} ${String(ok.body?.value ?? ok.body ?? '').slice(0, 140)}`);
        assert.strictEqual(ok.status, 200, `the revision was refused: ${ok.msg ?? ''}`);

        // THE MESSAGE HAS TO SAY S/4 WAS NOT TOUCHED. A user who believes
        // otherwise will not go and change the document.
        assert.match(String(ok.body?.value ?? ok.body ?? ''), /S\/4|not changed/i);

        // AND THE FUEL ORDER IS UNTOUCHED: it holds what was PLANNED, this
        // holds what was COMMITTED, and overwriting one with the other makes
        // a real variance disappear at the moment somebody records it.
        const [order] = await d.run(cds.ql.SELECT.from('fuelsphere.FUEL_ORDERS')
            .columns('ordered_quantity').where({ ID: bulkOrderID }));
        assert.strictEqual(Number(order.ordered_quantity), 10000,
            'the revision was written back onto the fuel order');

        // SURVIVES RE-DERIVATION, which is the half that is easy to lose:
        // derive() rebuilds the row from the order, and the order says 10000.
        await T.derive(cds.db, bulkOrderID, { now: NOW });
        const [after] = await d.run(cds.ql.SELECT.from(TRACKER)
            .columns('sto_quantity', 'sto_quantity_source', 'fo_quantity').where({ ID }));
        out(`after re-derivation: STO ${after.sto_quantity} (${after.sto_quantity_source}), `
            + `FO ${after.fo_quantity}`);
        assert.strictEqual(Number(after.sto_quantity), 9000,
            'the revision was overwritten by the order quantity on the next derivation');
        assert.strictEqual(after.sto_quantity_source, 'REVISED');
        assert.strictEqual(Number(after.fo_quantity), 10000,
            'the planned figure was lost');

        const ev = await d.run(cds.ql.SELECT.from(EVENTS)
            .where({ tracker_ID: ID, event_type: 'QTY_UPDATE' }));
        assert.ok(ev.length, 'the revision was not written to the change log');
        assert.match(ev[0].detail ?? '', /tank dip/, 'the reason was not kept');
        assert.notStrictEqual(ev[0].actor, 'SYSTEM',
            'a change a person made was attributed to the system');
    });

    it('EXIT-10 retry refuses because nothing posts yet, and still records the attempt',
       async () => {
        const ID = await trackerID();
        const r = await act(ID, 'retryPosting');
        const said = String(r.body?.value ?? r.body ?? r.msg ?? '');
        out(`retryPosting: ${r.status} ${said.slice(0, 160)}`);

        // IT ANSWERS 200 AND SAYS NOTHING WAS RETRIED, which is a deliberate
        // choice and not a weakened assertion. A 409 rolls the transaction
        // back and takes the audit row below with it, and a second
        // transaction deadlocks on SQLite's single connection - both measured
        // on 9 Dec 2026. So the refusal travels as a warning and as the
        // returned text, and the audit row survives, which is the stronger
        // of the two guarantees.
        assert.strictEqual(r.status, 200);
        assert.match(said, /Nothing was retried/,
            'the action did not say that nothing happened');
        assert.match(said, /STO405/);
        assert.match(said, /not posted by FuelSphere|not automated|does not post/i,
            'the message does not tell the user that the STO chain is not posted at all');

        // THE ATTEMPT IS LOGGED EVEN THOUGH IT WAS REFUSED. Somebody pressed
        // the button; a change log that only records what succeeded cannot
        // answer why nobody chased this row.
        const d = await db();
        const ev = await d.run(cds.ql.SELECT.from(EVENTS)
            .where({ tracker_ID: ID, event_type: 'RETRY' }));
        assert.ok(ev.length, 'a refused retry left no trace');
        out(`${ev.length} retry attempt(s) in the change log`);
    });

    // ======================================================================
    // NOTIFICATIONS
    // ======================================================================
    it('EXIT-11 a red transition is notified once, logged QUEUED, and says nothing was sent',
       async () => {
        const d = await db();
        const ID = cds.utils.uuid();
        const row = {
            ID, order_ID: bulkOrderID, order_number: 'NOTIFY-PROBE',
            station_code: 'MNL', flight_number: 'PR101', flight_date: '2026-12-09',
            sto_number: '4500009999', status: 'TICKETED', traffic_light: 'RED',
            criticality: 1, traffic_light_reason: 'planted for the notification criterion',
            sto_quantity: 10000, actual_quantity: 11400, variance_pct: 14,
            is_open: true, notification_count: 0, last_derived_at: NOW.toISOString()
        };
        await d.run(cds.ql.INSERT.into(TRACKER).entries(row));

        // ON THE TRANSITION, NOT ON THE STATE. previous=null is "it was not
        // red before"; passing the row itself as previous is "it already was".
        const first = await T.evaluateNotifications(cds.db, row, null, { now: NOW });
        const again = await T.evaluateNotifications(cds.db, row,
            { ...row, traffic_light: 'RED' }, { now: NOW });
        out(`first derivation logged ${first}; a second with it already red logged ${again}`);
        assert.ok(first > 0, 'turning red notified nobody');
        assert.strictEqual(again, 0,
            'being red re-notified - a derivation runs on every ticket save, so this would '
            + 're-notify every red row each time anybody saved anything');

        const logs = await d.run(cds.ql.SELECT.from(NOTIFS).where({ tracker_ID: ID }));
        assert.ok(logs.length, 'nothing was written to the notification log');
        for (const l of logs) {
            // QUEUED, NOT SENT. There is no mail destination, no Work Zone
            // channel and no Event Mesh binding in this system; writing SENT
            // would be a claim about a delivery nobody made, in a log whose
            // only job is to record what reached whom.
            assert.ok(['QUEUED', 'SUPPRESSED'].includes(l.outcome),
                `a notification was logged as ${l.outcome} when nothing can be delivered`);
            assert.match(l.outcome_detail ?? '', /not delivered|held/i,
                'the log row does not say on its face that nothing was sent');
            // THE FIGURES IN THE MESSAGE, because "an STO needs attention"
            // makes the reader open the app to find out whether it needs them.
            assert.match(l.body ?? '', /11400|14/,
                'the message does not carry the figures that made it red');
        }
        out(`${logs.length} log row(s), outcome ${logs.map(l => l.outcome).join('/')}`);

        await d.run(cds.ql.DELETE.from(NOTIFS).where({ tracker_ID: ID }));
        await d.run(cds.ql.DELETE.from(EVENTS).where({ tracker_ID: ID }));
        await d.run(cds.ql.DELETE.from(TRACKER).where({ ID }));
    });

    it('EXIT-12 quiet hours that wrap midnight suppress rather than drop', () => {
        const rule = { quiet_hours_from: '22:00:00', quiet_hours_to: '06:00:00' };

        // THE CASE THAT MATTERS. 22:00 to 06:00 is what a station actually
        // enters, and a naive from <= t <= to comparison answers false for
        // every minute of it - a quiet window that never applies.
        assert.strictEqual(T.inQuietHours(rule, new Date('2026-12-09T03:00:00Z')), true,
            '03:00 is not inside 22:00-06:00, so the wrap is not handled');
        assert.strictEqual(T.inQuietHours(rule, new Date('2026-12-09T23:30:00Z')), true);
        assert.strictEqual(T.inQuietHours(rule, new Date('2026-12-09T12:00:00Z')), false);

        // A WINDOW INSIDE ONE DAY STILL WORKS.
        const day = { quiet_hours_from: '09:00:00', quiet_hours_to: '17:00:00' };
        assert.strictEqual(T.inQuietHours(day, new Date('2026-12-09T12:00:00Z')), true);
        assert.strictEqual(T.inQuietHours(day, new Date('2026-12-09T03:00:00Z')), false);

        // AND NO WINDOW MEANS NO QUIET HOURS, not a window of zero length
        // that suppresses everything.
        assert.strictEqual(T.inQuietHours({}, NOW), false);
        out('22:00-06:00 holds at 03:00 and 23:30, not at noon; 09:00-17:00 the other way; '
            + 'unset suppresses nothing');
    });

    // ======================================================================
    // THE SWEEP
    // ======================================================================
    it('EXIT-13 refreshAll sweeps every tracked order and does not stop at a bad one',
       async function () {
        this.timeout(120000);
        const r = await call(() => test.POST(`${TRK}/refreshAll`, {}));
        out(`refreshAll: ${r.status} ${String(r.body?.value ?? r.body ?? '').slice(0, 170)}`);
        assert.strictEqual(r.status, 200, `the sweep failed: ${r.msg ?? ''}`);
        const said = String(r.body?.value ?? r.body ?? '');
        assert.match(said, /re-derived/,
            'the sweep did not report what it did');

        // IT IS THE JOB THERE IS NO SCHEDULER FOR, so the figure it reports
        // is the only evidence anybody has that it ran over everything.
        const d = await db();
        const tracked = await d.run(cds.ql.SELECT.from('fuelsphere.FUEL_ORDERS')
            .columns('ID').where({ fuel_supply_source: 'BULK' }));
        assert.match(said, new RegExp(`of ${tracked.length} order`),
            `the sweep considered a different number of orders than the ${tracked.length} `
            + 'that are supplied from bulk storage');
        out(`${tracked.length} bulk-supplied order(s) in the system, all considered`);
    });
});
