/**
 * sto-tracker.js - deriving one STO tracker row, and saying why it is amber.
 *
 * ===========================================================================
 * WHAT THIS FILE IS RESPONSIBLE FOR
 * ===========================================================================
 *
 * A tracker row is a JOIN plus a JUDGEMENT. The join - order, flight, ticket,
 * tank farm, into-plane agent - is mechanical. The judgement is the status and
 * the traffic light, and the whole value of the app is in it: a controller
 * opens this list to be told which of two hundred uplifts needs them, and a
 * light that is wrong in either direction costs more than no light at all.
 *
 * SO THE RULES ARE DATA, NOT CODE. Every threshold comes from
 * STO_TRACKER_RULE, resolved per carrier, and `traffic_light_reason` records
 * WHICH threshold fired and what the figure was. A red row whose reason reads
 * "actual 11,400 L is 14.0% over the STO quantity, above the 5.0%
 * over-delivery tolerance" needs no explaining; a bare red light does.
 *
 * THE STATUS AND THE LIGHT ARE PURE FUNCTIONS, exported, and the harness calls
 * them directly on hand-built rows. That is deliberate: constructing a late
 * goods receipt at period end through nine entities takes a fixture nobody
 * maintains, and the arithmetic is where the mistakes are.
 *
 * ===========================================================================
 * THE ONE THING THAT IS NOT DERIVED FROM DOCUMENTS
 * ===========================================================================
 *
 * There is no STO integration. Nothing fills s4_sto_number, so every row in
 * this system sits at PENDING_STO, and the first draft of these rules painted
 * the entire board RED for it - "STO still open after the flight is closed"
 * fires on every historic order. A board that is uniformly red carries no
 * information, and worse, it hides the rows that are red for a REAL reason.
 *
 * PENDING_STO therefore reads AMBER and only once the flight is near, with a
 * reason that names the integration rather than the row. A future order with
 * no STO is not late; a yesterday's flight with no STO is, and the controller
 * can do nothing about either, which is exactly what an amber says and a red
 * does not.
 */
'use strict';

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE } = cds.ql;

const ORDERS   = 'fuelsphere.FUEL_ORDERS';
const TICKETS  = 'fuelsphere.FUEL_TICKETS';
const FLIGHTS  = 'fuelsphere.FLIGHT_SCHEDULE';
const TANKS    = 'fuelsphere.STORAGE_LOCATION';
const PLANTMAP = 'fuelsphere.STATION_PLANT_MAP';
const TRACKER  = 'fuelsphere.STO_TRACKER';
const EVENTS   = 'fuelsphere.STO_TRACKER_EVENT';
const NOTIFS   = 'fuelsphere.STO_TRACKER_NOTIFICATION';
const RULES    = 'fuelsphere.STO_TRACKER_RULE';
const NRULES   = 'fuelsphere.STO_NOTIFICATION_RULE';

const LOG = cds.log('sto-tracker');

/** The statuses, as constants, so a typo is a crash and not a silent state. */
const S = {
    PENDING_STO:  'PENDING_STO',
    CREATED:      'CREATED',
    AWAITING:     'AWAITING',
    TICKETED:     'TICKETED',
    GI_POSTED:    'GI_POSTED',
    GR_POSTED:    'GR_POSTED',
    INVOICE_PEND: 'INVOICE_PEND',
    CLOSED:       'CLOSED',
    ERROR:        'ERROR',
    CANCELLED:    'CANCELLED'
};

const LIGHT = { GREEN: 'GREEN', AMBER: 'AMBER', RED: 'RED' };
const CRITICALITY = { GREEN: 3, AMBER: 2, RED: 1 };

/**
 * THE FALLBACK THRESHOLDS, and they are here rather than only in the seed for
 * one reason: a carrier with no rule row and an empty rule table must still
 * get a light. A derivation that returns no judgement because configuration
 * is missing is the failure mode this app exists to prevent.
 *
 * `source` travels with them so the object page can say whether a row was
 * judged by a configured rule or by these.
 */
const FALLBACK = {
    variance_tolerance_pct: 2.0,
    over_delivery_pct: 5.0,
    ticket_due_hours: 6,
    gr_due_hours: 24,
    invoice_open_days: 30,
    amber_escalate_hours: 12,
    rule_name: 'Built-in default',
    source: 'FALLBACK'
};

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const r2 = (v) => (v === null ? null : Math.round(v * 100) / 100);
const r3 = (v) => (v === null ? null : Math.round(v * 1000) / 1000);
const iso = (d) => (d ? new Date(d).toISOString() : null);
const hoursBetween = (from, to) =>
    (!from || !to ? null : (new Date(to) - new Date(from)) / 3600000);
const daysBetween = (from, to) =>
    (!from || !to ? null : (new Date(to) - new Date(from)) / 86400000);

// ===========================================================================
// THE RULE THAT APPLIES
// ===========================================================================

/**
 * SPECIFICITY BEFORE PRIORITY, which is the convention
 * srv/lib/parameter-store.js established and this follows rather than
 * inventing a second one: a row naming this carrier beats a row naming none,
 * whatever the dates say about the two.
 *
 * MISSING COLUMNS FALL BACK INDIVIDUALLY, not as a block. A carrier rule that
 * sets a variance tolerance and leaves the hour thresholds null is a
 * half-configured rule, and taking its nulls literally would mean no ticket
 * SLA at all for that carrier - a configuration mistake turning a check off
 * rather than loosening it.
 */
async function resolveRule(tx, carrierCode, asOf) {
    const on = (asOf ? String(asOf).slice(0, 10) : new Date().toISOString().slice(0, 10));
    let rows = [];
    try {
        rows = await tx.run(SELECT.from(RULES).where({ is_active: true }));
    } catch (e) {
        LOG.warn('STO_TRACKER_RULE could not be read; falling back to built-in thresholds', e);
        return { ...FALLBACK };
    }
    const live = rows.filter(r =>
        (!r.valid_from || String(r.valid_from).slice(0, 10) <= on) &&
        (!r.valid_to || String(r.valid_to).slice(0, 10) >= on));

    const specific = carrierCode ? live.find(r => r.carrier_code === carrierCode) : null;
    const general = live.find(r => !r.carrier_code);
    const chosen = specific || general;

    // THE CARRIER MASTER ALREADY HOLDS A DELIVERY QUANTITY TOLERANCE, and
    // using it is not a convenience - it is the avoidance of a second
    // opinion. CARRIER_MASTER.delivery_qty_tol_pct is what the delivery
    // reconciliation compares an uplift against; a separate STO variance
    // tolerance that happened to differ would mean one quantity comparison
    // judged two ways, and a row amber on one screen and green on the other.
    //
    // ONLY AS A FALLBACK BEHIND AN EXPLICIT STO RULE. Where somebody has
    // configured a tolerance for STOs specifically, they meant it.
    let carrierTol = null;
    if (carrierCode) {
        try {
            const [c] = await tx.run(SELECT.from('fuelsphere.CARRIER_MASTER')
                .columns('delivery_qty_tol_pct').where({ carrier_code: carrierCode }));
            if (c && c.delivery_qty_tol_pct !== null && c.delivery_qty_tol_pct !== undefined) {
                carrierTol = Number(c.delivery_qty_tol_pct);
            }
        } catch (e) { carrierTol = null; }
    }

    if (!chosen) {
        return {
            ...FALLBACK,
            variance_tolerance_pct: carrierTol === null
                ? FALLBACK.variance_tolerance_pct : carrierTol,
            rule_name: carrierTol === null ? FALLBACK.rule_name
                : `Carrier master delivery tolerance (${carrierCode})`,
            source: carrierTol === null ? 'FALLBACK' : 'CARRIER_MASTER'
        };
    }

    const pick = (key) => {
        if (chosen[key] !== null && chosen[key] !== undefined) return Number(chosen[key]);
        if (key === 'variance_tolerance_pct' && carrierTol !== null) return carrierTol;
        return FALLBACK[key];
    };
    return {
        variance_tolerance_pct: pick('variance_tolerance_pct'),
        over_delivery_pct: pick('over_delivery_pct'),
        ticket_due_hours: pick('ticket_due_hours'),
        gr_due_hours: pick('gr_due_hours'),
        invoice_open_days: pick('invoice_open_days'),
        amber_escalate_hours: pick('amber_escalate_hours'),
        rule_name: chosen.rule_name,
        source: specific ? 'CARRIER' : 'DEFAULT'
    };
}

// ===========================================================================
// THE STATUS
// ===========================================================================

/**
 * Which of the ten states this row is in.
 *
 * ORDERED MOST DECISIVE FIRST, and the order IS the logic: a cancelled flight
 * is cancelled whatever documents exist, a failed posting is an error however
 * far down the chain it got, and an STO that was never raised cannot be
 * anywhere later than PENDING_STO however complete the rest looks.
 *
 * `now` IS A PARAMETER, never read from the clock inside. Every one of these
 * criteria is reproducible in the harness because of it.
 */
function deriveStatus(f, now = new Date()) {
    if (f.order_cancelled) return S.CANCELLED;
    if (f.error_message) return S.ERROR;
    if (!f.sto_number) return S.PENDING_STO;

    if (f.gr_number) {
        // CLOSED IS THE ONLY STATE WITH THREE CONDITIONS, because it is the
        // only one that means "nobody needs to look at this again": the goods
        // receipt posted, the delivery was marked complete, and no accrual is
        // still open. Two out of three is INVOICE_PEND, which is a queue.
        if (f.invoice_open) return S.INVOICE_PEND;
        if (f.delivery_completed) return S.CLOSED;
        return S.GR_POSTED;
    }
    if (f.gi_number) return S.GI_POSTED;
    if (f.ticket_number) return S.TICKETED;

    // CREATED vs AWAITING. The specification separates "STO created" from
    // "before STD, no ticket yet", which overlap in words; the boundary drawn
    // here is the FLIGHT DATE, because it needs no configuration and a reader
    // can check it. Before the flight date nothing is due, so the row is
    // merely created; from the flight date on, an uplift is expected.
    if (f.flight_date && String(f.flight_date).slice(0, 10) > iso(now).slice(0, 10)) {
        return S.CREATED;
    }
    return S.AWAITING;
}

// ===========================================================================
// THE TRAFFIC LIGHT
// ===========================================================================

/**
 * Green, amber or red, and WHY.
 *
 * EVERY BRANCH RETURNS A SENTENCE WITH THE FIGURES IN IT. The rules are
 * configurable per carrier, so a reader cannot even assume which threshold
 * applied - naming the number that fired and the number it was measured
 * against is the difference between a light somebody acts on and a light
 * somebody asks about.
 *
 * RED IS CHECKED FIRST AND RETURNS IMMEDIATELY. A row can satisfy three
 * amber rules and one red; showing amber because it was evaluated first would
 * be the one failure this app cannot have.
 */
function deriveLight(f, rule, status, now = new Date()) {
    const nowIso = iso(now);
    const out = (light, reason) => ({
        traffic_light: light,
        criticality: CRITICALITY[light],
        traffic_light_reason: reason
    });

    if (status === S.CANCELLED) {
        return out(LIGHT.GREEN, 'Cancelled: the flight was cancelled or the fuel order '
            + 'withdrawn, so nothing is outstanding.');
    }
    if (status === S.CLOSED) {
        return out(LIGHT.GREEN, 'Closed: goods receipt posted, delivery completed and no '
            + 'accrual outstanding.');
    }

    // ---- RED -------------------------------------------------------------

    if (f.error_message) {
        return out(LIGHT.RED, 'S/4 posting failed: '
            + String(f.error_message).slice(0, 220));
    }

    // A TICKET WITH NO STO IS THE WORST OF THESE, and the only one that
    // cannot be explained by waiting. Fuel physically left a tank the airline
    // owns and no document was raised to move it, so the stock is gone from
    // the farm and present nowhere.
    if (f.ticket_number && !f.sto_number) {
        return out(LIGHT.RED, `Ticket ${f.ticket_number} records an uplift from own storage `
            + 'with no stock transport order behind it - the fuel has moved and no document '
            + 'moved with it.');
    }

    const vpct = num(f.variance_pct);
    if (vpct !== null && vpct > rule.over_delivery_pct) {
        return out(LIGHT.RED, `Uplifted ${f.actual_quantity} ${f.actual_uom || ''} against an `
            + `STO quantity of ${f.sto_quantity}: ${r3(vpct)}% over, above the `
            + `${rule.over_delivery_pct}% over-delivery tolerance S/4 will accept.`);
    }

    // A GOODS ISSUE WITHOUT A RECEIPT AT PERIOD END is stock in transit
    // across a close: it has left the farm in one period and arrived nowhere
    // in it. Measured on the calendar month, which is what "period end" means
    // in the absence of an S/4 period calendar in this system.
    if (f.gi_number && !f.gr_number && f.gi_date) {
        const giMonth = String(f.gi_date).slice(0, 7);
        const nowMonth = nowIso.slice(0, 7);
        if (giMonth < nowMonth) {
            return out(LIGHT.RED, `Goods issue ${f.gi_number} posted in ${giMonth} and no goods `
                + 'receipt against it: the stock crossed a period end in transit.');
        }
    }

    // THE FLIGHT HAS FLOWN AND THE STO IS STILL OPEN. Excluded for
    // PENDING_STO, which is the integration gap and not this row's fault -
    // see the head of this file.
    const flown = !!f.aibt;
    if (flown && [S.CREATED, S.AWAITING].includes(status)) {
        return out(LIGHT.RED, `The flight went on-blocks at ${iso(f.aibt)} and STO `
            + `${f.sto_number} is still open with no fuel ticket against it.`);
    }

    // ---- AMBER -----------------------------------------------------------

    if (status === S.PENDING_STO) {
        // AMBER AND NOT RED, AND ONLY ONCE THE FLIGHT IS NEAR. Every row in
        // the system is in this state because the S/4 STO integration does
        // not exist; a red board would hide the rows that are red for a
        // reason a person can act on.
        const due = f.flight_date
            && String(f.flight_date).slice(0, 10) <= nowIso.slice(0, 10);
        if (due || flown) {
            return out(LIGHT.AMBER, 'No stock transport order has been raised for this order. '
                + 'The S/4 STO integration is not in place, so this is a system gap and not a '
                + 'missing step at the station.');
        }
        return out(LIGHT.GREEN, 'Order placed against own bulk storage. The stock transport '
            + 'order is raised when the S/4 integration posts it; nothing is due yet.');
    }

    if (!f.ticket_number && flown && rule.ticket_due_hours !== null) {
        const since = hoursBetween(f.aibt, now);
        if (since !== null && since > rule.ticket_due_hours) {
            return out(LIGHT.AMBER, `No fuel ticket ${r2(since)} hours after on-blocks, against `
                + `a ${rule.ticket_due_hours}-hour expectation (${rule.rule_name}).`);
        }
    }

    if (f.gi_number && !f.gr_number && rule.gr_due_hours !== null) {
        const since = hoursBetween(f.gi_date, now);
        if (since !== null && since > rule.gr_due_hours) {
            return out(LIGHT.AMBER, `Goods issue ${f.gi_number} posted ${r2(since)} hours ago `
                + `and no goods receipt against it, against a ${rule.gr_due_hours}-hour `
                + `expectation (${rule.rule_name}).`);
        }
    }

    if (vpct !== null && Math.abs(vpct) > rule.variance_tolerance_pct) {
        return out(LIGHT.AMBER, `Uplifted ${f.actual_quantity} ${f.actual_uom || ''} against an `
            + `STO quantity of ${f.sto_quantity}: ${r3(vpct)}% variance, outside the `
            + `${rule.variance_tolerance_pct}% tolerance but within the `
            + `${rule.over_delivery_pct}% over-delivery limit.`);
    }

    if (f.invoice_open && f.gr_date && rule.invoice_open_days !== null) {
        const open = daysBetween(f.gr_date, now);
        if (open !== null && open > rule.invoice_open_days) {
            return out(LIGHT.AMBER, `The into-plane accrual has been open ${Math.round(open)} `
                + `days since the goods receipt, against ${rule.invoice_open_days} days `
                + `(${rule.rule_name}).`);
        }
    }

    return out(LIGHT.GREEN, 'On track: the documents match the point the uplift has reached '
        + 'and any quantity variance is within tolerance.');
}

// ===========================================================================
// AGES - READ LIVE, NEVER STORED
// ===========================================================================

/**
 * An age in a column is wrong one second after it is written, and a FILTER on
 * such a column is meaningless. These two are computed on every read instead,
 * which is why they are virtual on the service and absent from the table.
 */
function liveAges(row, now = new Date()) {
    return {
        ageHours: r2(hoursBetween(row.sto_created_at || row.created_at, now)),
        amberHours: row.traffic_light === 'AMBER'
            ? r2(hoursBetween(row.amber_since, now)) : null
    };
}

// ===========================================================================
// THE JOIN
// ===========================================================================

/**
 * Everything one tracker row needs, gathered from seven places.
 *
 * THE TICKET IS THE LATEST OF POSSIBLY SEVERAL. One STO can be drawn down by
 * more than one uplift - the goods issue is per ticket, which is recorded on
 * db/s4-fuel-posting.cds - so the row shows the latest and the actual
 * quantity is the SUM. Showing the latest ticket's quantity as "actual" would
 * understate a two-bowser uplift and produce a variance that is an artefact
 * of how many trucks came.
 */
async function gather(tx, orderID) {
    const [order] = await tx.run(SELECT.from(ORDERS).where({ ID: orderID }));
    if (!order) return null;

    const tickets = await tx.run(SELECT.from(TICKETS)
        .where({ order_ID: orderID })
        .orderBy({ created_at: 'desc' }));
    const latest = tickets[0] || null;

    let flight = null;
    if (order.flight_ID) {
        [flight] = await tx.run(SELECT.from(FLIGHTS).where({ ID: order.flight_ID }));
    }

    // The tank farm at this station. There can be more than one; the first
    // active BULK row is taken and the object page shows which, so a station
    // with two farms is visible rather than silently halved.
    let farm = null;
    if (order.station_code) {
        [farm] = await tx.run(SELECT.from(TANKS)
            .where({ station_code: order.station_code, location_type: 'BULK', is_active: true })
            .orderBy('code'));
    }

    // THE RECEIVING PLANT, FROM THE MAPPING FIRST AND THE AIRPORT MASTER
    // SECOND.
    //
    // STATION_PLANT_MAP IS THE RIGHT SOURCE AND HAS NO ROWS in this
    // repository - it is per carrier and per station, which is what a
    // multi-carrier operation needs. MASTER_AIRPORTS.s4_plant_code is the
    // station's plant irrespective of carrier, which is correct wherever one
    // carrier operates and is the reason the receiving plant is not blank on
    // every row. plant_source says which answered, so a reader can tell a
    // carrier-specific mapping from a station default - and so the day the
    // mapping is populated, the rows that change are identifiable.
    // BY airport_ID WHERE THERE IS ONE, BY station_code OTHERWISE - and the
    // second is the case that matters. An order raised with a station code
    // and no airport association is ordinary (FUEL_ORDERS carries both, and
    // the string is what a screen and an import fill), and the first version
    // of this block keyed on airport_ID alone: every such order reported no
    // receiving plant at all, with plant_source saying NONE as though the
    // master data were missing. MNL carries plant MNL1 and the tracker showed
    // nothing - caught by EXIT-1 of the tracker harness asserting the plant
    // rather than only printing it.
    let plant = null, plantSource = 'NONE';
    let airportID = order.airport_ID || null;
    if (!airportID && order.station_code) {
        try {
            const [ap] = await tx.run(SELECT.from('fuelsphere.MASTER_AIRPORTS')
                .columns('ID').where({ iata_code: order.station_code }));
            airportID = ap ? ap.ID : null;
        } catch (e) { airportID = null; }
    }
    if (airportID) {
        try {
            const [mapped] = await tx.run(SELECT.from(PLANTMAP)
                .where({ airport_ID: airportID, is_active: true }));
            if (mapped && mapped.plant_werks) {
                plant = { werks: mapped.plant_werks };
                plantSource = 'STATION_PLANT_MAP';
            }
        } catch (e) { /* the mapping is optional */ }
        if (!plant) {
            try {
                const [ap] = await tx.run(SELECT.from('fuelsphere.MASTER_AIRPORTS')
                    .columns('s4_plant_code').where({ ID: airportID }));
                if (ap && ap.s4_plant_code) {
                    plant = { werks: ap.s4_plant_code };
                    plantSource = 'AIRPORT_MASTER';
                }
            } catch (e) { /* nothing more to try */ }
        }
    }

    // The into-plane arrangement, through the SAME resolver the posting and
    // the order page use - not a second query that could disagree with them.
    //
    // THE RESOLVER ANSWERS { resolved, row }, NOT A ROW. Reading its fields
    // off the top-level object yields undefined for every one of them, which
    // is an agent block that is silently always empty - the kind of failure
    // that looks like missing master data.
    let designation = null;
    try {
        const { resolveDesignation } = require('./designation-resolver');
        const r = await resolveDesignation({
            flightNumber: flight ? flight.flight_number : null,
            stationCode: order.station_code || null,
            asOfDate: order.requested_date
                || (order.created_at ? String(order.created_at).slice(0, 10) : null),
            carrierCode: order.carrier_code || null
        });
        if (r && r.resolved && r.row) {
            const d = r.row;
            designation = {
                into_plane_mode: d.into_plane_mode || null,
                into_plane_agent_name: d.into_plane_agent_name || null,
                into_plane_agent_code: null,
                into_plane_contract_number: null,
                into_plane_contract_line_item: d.into_plane_contract_line_item || null,
                into_plane_contract_ID: d.into_plane_contract_ID || null,
                fuel_supply_mode: d.fuel_supply_mode || null,
                axis: r.axis || null
            };
            // THE CODE AND THE CONTRACT NUMBER LIVE ON THE MASTERS, as
            // order-service.js records: the view carries the keys, not the
            // text. Read rather than denormalised a second time.
            if (d.into_plane_agent_ID) {
                const [a] = await tx.run(SELECT.from('fuelsphere.MASTER_SUPPLIERS')
                    .columns('supplier_code').where({ ID: d.into_plane_agent_ID }));
                designation.into_plane_agent_code = (a && a.supplier_code) || null;
            }
            if (d.into_plane_contract_ID) {
                const [c] = await tx.run(SELECT.from('fuelsphere.MASTER_CONTRACTS')
                    .columns('contract_number').where({ ID: d.into_plane_contract_ID }));
                designation.into_plane_contract_number = (c && c.contract_number) || null;
            }
        }
    } catch (e) {
        LOG.warn(`designation could not be resolved for order ${orderID}`, e);
    }

    // The cost object this expense is charged to. EFFECTIVE-DATED AND
    // PRIORITISED, as the table is: the highest-priority live row for this
    // station wins, which is the convention COST_CENTER_MAPPING was built
    // with and which nothing had yet applied.
    let cost = null;
    if (order.station_code) {
        try {
            const on = order.requested_date
                ? String(order.requested_date).slice(0, 10)
                : new Date().toISOString().slice(0, 10);
            const rows = await tx.run(SELECT.from('fuelsphere.COST_CENTER_MAPPING')
                .where({ airport_code: order.station_code, is_active: true }));
            const live = rows.filter(r =>
                (!r.effective_from || String(r.effective_from).slice(0, 10) <= on) &&
                (!r.effective_to || String(r.effective_to).slice(0, 10) >= on));
            live.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
            cost = live[0] || null;
        } catch (e) { cost = null; }
    }

    // The S/4 material, which the STO line needs and which lives on the
    // product master rather than on the order.
    let material = null;
    if (order.product_ID) {
        try {
            const [p] = await tx.run(SELECT.from('fuelsphere.MASTER_PRODUCTS')
                .columns('s4_material_number').where({ ID: order.product_ID }));
            material = (p && p.s4_material_number) || null;
        } catch (e) { material = null; }
    }

    return { order, tickets, latest, flight, farm, plant, plantSource,
             designation, material, cost };
}

/** The flat fact set the two pure functions judge. */
function flatten(g, now = new Date()) {
    const { order, tickets, latest, flight, farm, plant, designation } = g;

    // THE ORDER'S QUANTITY IS THE PLANNED STO QUANTITY. There is no separate
    // S/4 STO quantity column to read: one STO per order, raised from it, so
    // until somebody revises the STO the two are the same figure. A revision
    // is held on the tracker row itself and overlaid in derive().
    const stoQty = num(order.ordered_quantity);

    // SUMMED ACROSS TICKETS, for the reason gather() records.
    const actual = tickets.length
        ? tickets.reduce((s, t) => s + (num(t.quantity) || 0), 0) : null;

    const variance = (actual !== null && stoQty) ? r2(actual - stoQty) : null;
    const variancePct = (variance !== null && stoQty) ? r3((variance / stoQty) * 100) : null;

    // THE POSTING MESSAGE, KEPT VERBATIM. Only a FAILED attempt counts: a
    // successful posting also carries a message and treating any message as
    // an error would paint every completed row red.
    const err = latest && latest.s4_posting_status
        && ['E', 'POERR', 'GRERR'].includes(latest.s4_posting_status)
        ? latest.s4_posting_message : null;

    return {
        order_cancelled: ['Cancelled', 'CANCELLED', 'Withdrawn'].includes(order.status),
        error_message: err,

        sto_number: order.s4_sto_number || null,
        sto_item: order.s4_sto_item || null,
        sto_status_s4: order.sto_status || null,

        flight_date: flight ? flight.flight_date : null,
        aibt: flight ? flight.aibt : null,

        ticket_number: latest ? latest.ticket_number : null,
        gi_number: latest ? latest.s4_gi_number : null,
        gi_year: latest ? latest.s4_gi_year : null,
        gi_date: latest ? (latest.s4_fi_posting_date || null) : null,
        gr_number: latest ? latest.s4_gr_number : null,
        gr_year: latest ? latest.s4_gr_year : null,
        gr_date: latest ? (latest.s4_fi_posting_date || null) : null,

        sto_quantity: stoQty,
        actual_quantity: actual === null ? null : r2(actual),
        actual_uom: latest ? latest.uom_code : null,
        variance_qty: variance,
        variance_pct: variancePct,

        // NO RATE EXISTS TO ACCRUE AGAINST, so the accrual is open whenever a
        // goods receipt has posted and nothing has been invoiced. That is a
        // statement about documents, which this system has, rather than about
        // amounts, which it does not.
        invoice_open: !!(latest && latest.s4_gr_number && !latest.s4_invoice_number),
        delivery_completed: false,   // overlaid from the stored row by derive()

        farm, plant, designation, order, latest, flight
    };
}

// ===========================================================================
// DERIVE AND STORE
// ===========================================================================

/**
 * Re-derive one order's tracker row, appending an event for anything a reader
 * would notice changed.
 *
 * AN EVENT FOR A CHANGE, NOT FOR A DERIVATION. Writing a row every time the
 * derivation runs would bury the four events that matter under hundreds that
 * say nothing happened - and this runs on every order and ticket save.
 *
 * `actor` IS 'SYSTEM' UNLESS A PERSON ASKED. A derivation triggered by a
 * ticket save is the system's doing even though a person caused it: someone
 * auditing who set delivery completed must not be shown the name of whoever
 * happened to save a ticket that re-derived the row.
 */
async function derive(tx, orderID, { actor = 'SYSTEM', now = new Date() } = {}) {
    const g = await gather(tx, orderID);
    if (!g) return { skipped: 'no such order' };

    const FS = require('./fuel-source');
    if (!FS.needsStockTransport(g.order.fuel_supply_source)) {
        // NOT A STOCK TRANSFER, SO NOT TRACKED HERE. A supplier order has a
        // purchase order and a temp-tank order has no S/4 document at all;
        // neither has an STO to follow. An existing row is left alone rather
        // than deleted - an order switched away from bulk storage had a real
        // history and deleting it would erase the evidence of the switch.
        return { skipped: 'not supplied from bulk storage' };
    }

    const [existing] = await tx.run(SELECT.from(TRACKER).where({ order_ID: orderID }));
    const f = flatten(g, now);
    if (existing) f.delivery_completed = existing.delivery_completed === true;
    if (existing && num(existing.sto_quantity) !== null
            && existing.sto_quantity_source === 'REVISED') {
        // A REVISED STO QUANTITY SURVIVES RE-DERIVATION. It came from S/4 or
        // from a controller, and the order's figure is what was PLANNED - so
        // re-deriving must not quietly replace the committed quantity with
        // the planned one and make a real variance disappear.
        f.sto_quantity = num(existing.sto_quantity);
        const a = f.actual_quantity;
        f.variance_qty = (a !== null && f.sto_quantity) ? r2(a - f.sto_quantity) : null;
        f.variance_pct = (f.variance_qty !== null && f.sto_quantity)
            ? r3((f.variance_qty / f.sto_quantity) * 100) : null;
    }

    const rule = await resolveRule(tx, g.order.carrier_code, g.order.requested_date);
    const status = deriveStatus(f, now);
    const light = deriveLight(f, rule, status, now);

    // THE INTO-PLANE ACCRUAL, FROM THE AGENT'S CONTRACT RATE (10 Dec 2026).
    // MASTER_CONTRACTS.service_rate now carries the handling rate the head of
    // db/sto-tracker.cds said did not exist. The order's own agent contract
    // first, the station designation's second - the same contract the
    // into-plane invoice is checked against (srv/lib/service-rate.js). An
    // accrual exists once the goods receipt has posted: before that nothing
    // has been put in the wing on the books. The royalty has no rate source
    // anywhere and stays null.
    let ipAccrual = null, ipBasis = 'NO_RATE_SOURCE', ipCurrency = g.order.currency_code || null;
    if (f.gr_number && f.actual_quantity) {
        try {
            const { serviceRateFor } = require('./service-rate');
            const { toLitres } = require('./fuel-uom');
            const ipContract = g.order.into_plane_contract_ID
                || (g.designation && g.designation.into_plane_contract_ID) || null;
            const sr = ipContract
                ? await serviceRateFor({ order: { into_plane_contract_ID: ipContract },
                                         asOf: f.gr_date || g.order.requested_date }, tx)
                : null;
            const litres = toLitres(f.actual_quantity, f.actual_uom || 'LTR');
            if (sr && sr.rate && litres) {
                ipAccrual = r2(litres * sr.rate);
                ipBasis = 'CONTRACT_RATE';
                ipCurrency = sr.currency || ipCurrency;
            }
        } catch (e) {
            LOG.warn(`into-plane rate could not be resolved for order ${orderID}`, e);
        }
    }

    const sector = g.flight && g.flight.origin_airport && g.flight.destination_airport
        ? `${g.flight.origin_airport}-${g.flight.destination_airport}` : null;
    const d = g.designation || {};

    const row = {
        order_ID: orderID,
        order_number: g.order.order_number,
        sto_number: f.sto_number,
        sto_item: f.sto_item,
        sto_status_s4: f.sto_status_s4,

        flight_ID: g.order.flight_ID || null,
        flight_number: g.flight ? g.flight.flight_number : null,
        flight_date: f.flight_date,
        sector,
        tail_registration: (g.flight && g.flight.tail_registration)
            || (g.latest && g.latest.tail_registration) || null,
        carrier_code: g.order.carrier_code || null,
        aibt: f.aibt,

        station_code: g.order.station_code || null,
        receiving_plant: g.plant ? (g.plant.werks || null) : null,
        plant_source: g.plantSource || 'NONE',
        supplying_plant: g.farm ? g.farm.s4_plant_code : null,
        supplying_storage_loc: g.farm ? g.farm.s4_storage_location : null,
        tank_farm_code: g.farm ? g.farm.code : null,

        into_plane_mode: d.into_plane_mode || null,
        into_plane_agent_name: d.into_plane_agent_name || null,
        into_plane_agent_code: d.into_plane_agent_code || null,
        into_plane_contract_no: d.into_plane_contract_number || null,
        into_plane_contract_line: d.into_plane_contract_line_item || null,

        fo_quantity: num(g.order.ordered_quantity),
        fo_uom: g.order.uom_code || null,
        sto_quantity: f.sto_quantity,
        sto_quantity_source: (existing && existing.sto_quantity_source) || 'FUEL_ORDER',
        actual_quantity: f.actual_quantity,
        actual_uom: f.actual_uom,
        variance_qty: f.variance_qty,
        variance_pct: f.variance_pct,

        ticket_ID: g.latest ? g.latest.ID : null,
        ticket_number: f.ticket_number,
        gi_number: f.gi_number,
        gi_year: f.gi_year,
        gi_date: f.gi_date,
        gr_number: f.gr_number,
        gr_year: f.gr_year,
        gr_date: f.gr_date,
        gr_accounting_doc: g.latest ? (g.latest.s4_gr_accounting_doc || null) : null,

        into_plane_accrual: ipAccrual,
        royalty_accrual: null,
        accrual_currency: ipCurrency,
        // THE BASIS, NOT A ZERO. Where no contract rate resolves the accrual
        // stays null and says so: a 0.00 would read as an uplift that cost
        // nothing to put in the wing.
        accrual_basis: ipBasis,
        into_plane_invoice_no: g.latest ? (g.latest.s4_invoice_number || null) : null,
        into_plane_invoice_status: f.invoice_open ? 'OPEN'
            : (g.latest && g.latest.s4_invoice_number ? 'INVOICED' : null),
        royalty_invoice_no: null,

        status,
        ...light,
        error_message: f.error_message,
        delivery_completed: f.delivery_completed,

        // THE FIVE BUCKETS, DERIVED ONCE so the tabs and the KPI header
        // cannot disagree - see db/sto-tracker.cds.
        is_open: ![S.CLOSED, S.CANCELLED].includes(status),
        gi_pending: status === S.TICKETED,
        gr_pending: !!(f.gi_number && !f.gr_number),
        variance_out: f.variance_pct !== null
            && Math.abs(f.variance_pct) > rule.over_delivery_pct,
        invoice_pending: !!f.invoice_open,

        material: g.material || null,

        // ACCOUNT ASSIGNMENT CATEGORY, NOT AN ACCOUNT. 'K' is the S/4
        // category that says this STO line is consumed against a cost object
        // rather than put into stock - it is a document attribute, and the
        // specification names it. FuelSphere DOES NOT DETERMINE A GL ACCOUNT
        // and no account number appears in this file or in db/; the cost
        // centre below is read from the order's cost object where one is
        // resolved, never invented here.
        account_assignment: 'K',
        cost_centre: g.cost ? g.cost.cost_center : null,
        cost_centre_name: g.cost ? g.cost.cost_center_name : null,
        company_code: g.cost ? g.cost.company_code : null,
        profit_centre: g.cost ? g.cost.profit_center : null,
        over_delivery_pct: rule.over_delivery_pct,

        sto_created_at: (existing && existing.sto_created_at) || g.order.created_at,
        last_derived_at: iso(now)
    };

    // AMBER SINCE IS A LATCH. It is set the first time the light goes amber
    // and cleared when it leaves - so "amber for more than X hours" measures
    // this spell, not the first time this row was ever amber.
    if (light.traffic_light === LIGHT.AMBER) {
        row.amber_since = (existing && existing.traffic_light === LIGHT.AMBER
            && existing.amber_since) || iso(now);
    } else {
        row.amber_since = null;
    }

    let ID;
    const changes = [];
    if (existing) {
        ID = existing.ID;
        if (existing.status !== status) {
            changes.push({ event_type: 'STATUS', from_value: existing.status, to_value: status });
        }
        if (existing.traffic_light !== light.traffic_light) {
            changes.push({ event_type: 'LIGHT', from_value: existing.traffic_light,
                           to_value: light.traffic_light, detail: light.traffic_light_reason });
        }
        await tx.run(UPDATE(TRACKER).set(row).where({ ID }));
    } else {
        ID = cds.utils.uuid();
        await tx.run(INSERT.into(TRACKER).entries({ ID, ...row }));
        changes.push({ event_type: 'STATUS', from_value: null, to_value: status,
                       detail: light.traffic_light_reason });
    }

    for (const c of changes) await appendEvent(tx, ID, { actor, now, ...c });

    const notified = await evaluateNotifications(tx, { ID, ...row }, existing, { now });
    return { ID, status, ...light, changed: changes.length, notified };
}

/**
 * Append one timeline row.
 *
 * SEQ IS max+1 WITHIN THE TRACKER, not a timestamp: two events can land in
 * the same millisecond - a status change and the light change it caused - and
 * which came first still matters. The same reason S4_POSTING_ATTEMPTS carries
 * attempt_no.
 */
async function appendEvent(tx, trackerID, { event_type, from_value = null, to_value = null,
                                            actor = 'SYSTEM', detail = null,
                                            now = new Date() } = {}) {
    const prior = await tx.run(SELECT.from(EVENTS).columns('seq').where({ tracker_ID: trackerID }));
    const seq = prior.reduce((m, r) => Math.max(m, Number(r.seq) || 0), 0) + 1;
    await tx.run(INSERT.into(EVENTS).entries({
        ID: cds.utils.uuid(),
        tracker_ID: trackerID,
        seq,
        event_at: iso(now),
        event_type,
        from_value: from_value === null ? null : String(from_value).slice(0, 60),
        to_value: to_value === null ? null : String(to_value).slice(0, 60),
        actor,
        detail: detail === null ? null : String(detail).slice(0, 500)
    }));
    return seq;
}

// ===========================================================================
// NOTIFICATIONS
// ===========================================================================

/**
 * Which rules fire for this row, and log every one of them.
 *
 * NOTHING IS SENT. FuelSphere has no mail destination, no Work Zone
 * notification channel and no Event Mesh binding, so every row lands QUEUED
 * with a detail naming the channel that is not configured. Writing SENT would
 * be a claim about a delivery nobody made, in a log whose only job is to
 * record what reached whom.
 *
 * ONLY ON A TRANSITION. "Triggers: status change to Error, traffic light
 * turning Red" - turning, not being. A derivation that runs on every ticket
 * save would otherwise re-notify every red row in the system each time
 * anybody saved anything.
 */
async function evaluateNotifications(tx, row, previous, { now = new Date() } = {}) {
    let rules = [];
    try {
        rules = await tx.run(SELECT.from(NRULES).where({ is_active: true }));
    } catch (e) {
        LOG.warn('STO_NOTIFICATION_RULE could not be read; no notification was logged', e);
        return 0;
    }
    if (!rules.length) return 0;

    const wasError = previous && previous.status === S.ERROR;
    const wasRed = previous && previous.traffic_light === LIGHT.RED;
    const fired = [];

    if (row.status === S.ERROR && !wasError) fired.push('ERROR');
    if (row.traffic_light === LIGHT.RED && !wasRed) fired.push('RED');
    if (row.traffic_light === LIGHT.AMBER && row.amber_since) {
        const held = hoursBetween(row.amber_since, now);
        for (const r of rules.filter(x => x.rule_code === 'AMBER_AGED')) {
            const limit = r.threshold_hours === null || r.threshold_hours === undefined
                ? FALLBACK.amber_escalate_hours : Number(r.threshold_hours);
            if (held !== null && held > limit
                    && !(previous && previous.traffic_light === LIGHT.AMBER
                         && previous.last_notified_at
                         && hoursBetween(previous.last_notified_at, now) < limit)) {
                fired.push('AMBER_AGED');
            }
        }
    }
    if (!fired.length) return 0;

    let logged = 0;
    for (const code of [...new Set(fired)]) {
        for (const r of rules.filter(x => x.rule_code === code)) {
            // BY STATION. A coordinator at MNL must not be told about a red
            // STO at BOS; a rule with no station is the catch-all.
            if (r.station_code && r.station_code !== row.station_code) continue;

            const quiet = inQuietHours(r, now);
            await tx.run(INSERT.into(NOTIFS).entries({
                ID: cds.utils.uuid(),
                tracker_ID: row.ID,
                rule_code: code,
                triggered_at: iso(now),
                channel: r.channel || 'FIORI',
                recipients: [r.recipient_role, r.recipient_emails].filter(Boolean).join('; ')
                    || '(no recipient configured)',
                subject: `STO ${row.sto_number || '(not raised)'} ${row.traffic_light} - `
                    + `${row.station_code || ''} ${row.flight_number || ''}`.trim(),
                // THE FIGURES IN THE MESSAGE, because a notification that
                // says "an STO needs attention" makes the reader open the app
                // to find out whether it needs them.
                body: [
                    `Fuel order ${row.order_number}`,
                    `STO ${row.sto_number || 'not raised'}${row.sto_item ? '/' + row.sto_item : ''}`,
                    row.flight_number ? `Flight ${row.flight_number} ${row.flight_date || ''}` : null,
                    row.station_code ? `Station ${row.station_code}` : null,
                    `Status ${row.status}, light ${row.traffic_light}`,
                    row.sto_quantity !== null ? `STO quantity ${row.sto_quantity} ${row.fo_uom || ''}` : null,
                    row.actual_quantity !== null ? `Uplifted ${row.actual_quantity} ${row.actual_uom || ''}` : null,
                    row.variance_pct !== null ? `Variance ${row.variance_pct}%` : null,
                    row.traffic_light_reason
                ].filter(Boolean).join('\n'),
                outcome: quiet ? 'SUPPRESSED' : 'QUEUED',
                outcome_detail: quiet
                    ? `Raised inside the quiet hours configured on ${code} `
                      + `(${r.quiet_hours_from} - ${r.quiet_hours_to}), so it was held rather `
                      + 'than dropped - this row is the record that the system knew.'
                    : `Logged, not delivered: no ${r.channel || 'FIORI'} channel is configured `
                      + 'in this system. Nothing was sent to the recipients above.'
            }));
            logged += 1;
        }
    }

    if (logged) {
        await tx.run(UPDATE(TRACKER).set({
            last_notified_at: iso(now),
            notification_count: (Number(row.notification_count) || 0) + logged
        }).where({ ID: row.ID }));
        await appendEvent(tx, row.ID, {
            event_type: 'NOTIFIED', to_value: fired.join(','), now,
            detail: `${logged} notification(s) logged. Nothing was delivered - see the `
                + 'outcome on each.'
        });
    }
    return logged;
}

/**
 * QUIET HOURS CAN WRAP MIDNIGHT, which is the case that matters: 22:00-06:00
 * is the configuration a station actually enters, and a naive from <= t <= to
 * comparison answers false for every minute of it.
 */
function inQuietHours(rule, now) {
    const from = rule.quiet_hours_from, to = rule.quiet_hours_to;
    if (!from || !to) return false;
    const t = new Date(now).toISOString().slice(11, 19);
    return from <= to ? (t >= from && t <= to) : (t >= from || t <= to);
}

// ===========================================================================
// EVERY ROW
// ===========================================================================

/**
 * Re-derive every bulk-supplied order.
 *
 * THIS IS WHAT A SCHEDULER WOULD CALL, and there is no scheduler in this
 * system - CLAUDE.md section 2 says so. Until there is, a time threshold only
 * crosses when something triggers a derivation, which is why this is exposed
 * as an action rather than kept private: a job, a button or a test can all
 * reach it.
 */
async function deriveAll(tx, { now = new Date(), limit = 0 } = {}) {
    const FS = require('./fuel-source');
    const orders = await tx.run(SELECT.from(ORDERS).columns('ID')
        .where({ fuel_supply_source: FS.BULK_STORAGE }));
    const slice = limit > 0 ? orders.slice(0, limit) : orders;
    let derived = 0, notified = 0, failed = 0;
    for (const o of slice) {
        try {
            const r = await derive(tx, o.ID, { now });
            if (r && r.ID) { derived += 1; notified += r.notified || 0; }
        } catch (e) {
            // ONE BAD ORDER DOES NOT STOP THE SWEEP. A refresh that abandons
            // two hundred rows because one has unreadable master data is a
            // refresh nobody can rely on.
            failed += 1;
            LOG.error(`tracker derivation failed for order ${o.ID}`, e);
        }
    }
    return { considered: slice.length, derived, notified, failed };
}

module.exports = {
    S, LIGHT, CRITICALITY, FALLBACK,
    resolveRule, deriveStatus, deriveLight, liveAges,
    gather, flatten, derive, deriveAll, appendEvent, evaluateNotifications, inQuietHours
};
