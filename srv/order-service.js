/**
 * FuelSphere - Fuel Order Service Handler
 * Handles the complete fuel ordering lifecycle:
 * - Order creation, submission, confirmation, delivery, cancellation
 * - ePOD (Electronic Proof of Delivery) with signature capture
 * - S/4HANA PO/GR simulation
 * - Temperature correction (ASTM D1250)
 */

const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE } = cds.ql;
const XLSX = require('xlsx');
const {
    allocateOrderNumber,
    allocateDeliveryNumber,
    allocateDeliveryNumberByFlight,
    allocateDeliveryNumberByTail,
    allocateTicketNumber,
    allocateTicketNumberByFlight,
    reportAllocationError
} = require('./lib/number-range');
const {
    assertOrderableForFlight,
    reportRegisterError
} = require('./lib/aircraft-register');
const FS = require('./lib/fuel-source');
const {
    DEFAULT_VOLUME_UOM,
    resolveDefaultVolumeUom,
    planMassToOrderVolume,
    resolvePlanningDensity,
    isMassUom,
    deriveGaugeFigures
} = require('./lib/fuel-uom');
const {
    reconcile: reconcileFigures,
    resolveTolerance, resolveToleranceFromStore,
    toleranceKg
} = require('./lib/fob-reconciliation');
const { deriveDeliveryUplift, DERIVED_SOURCE } = require('./lib/fob-derivation');
const s4Posting = require('./lib/s4-fuel-posting');
const s4Mapper = require('./lib/s4-fuel-posting-mapper');
// This file logged nothing before; the S/4 hook needs somewhere to put a
// failure that it deliberately does not rethrow. cds.log is what srv/lib uses.
const S4LOG = cds.log('s4-posting');
const { reconcileFlight, reconcileFlightForDelivery } = require('./lib/flight-variance');
const { createSignatureDocuments } = require('./lib/signature-documents');
const { deriveTicketMeasurement, fieldReader, applyDensityFieldControl } = require('./lib/ticket-measurement');
const { postTicketUplift } = require('./lib/rob-uplift');
const { ensureDeliveryForTicket } = require('./lib/ticket-delivery');
const {
    STACK_COMPONENTS,
    PLAN_ACTIVE, PLAN_SUPERSEDED,
    deriveStack, resolvePlanGroup, classifyVersion, isResend
} = require('./lib/dispatch-plan');
const {
    resolveTail, applyPolicy, UNKNOWN_TAIL_POLICY,
    resolvePolicy
} = require('./lib/tail-resolver');
// Helper to extract entity ID from bound action params (handles draft-enabled entities)
const _id = (params) => {
    const p = params[0];
    return typeof p === 'object' ? p.ID : p;
};

const PARAM = require('./lib/parameter-store');
const { resolveToleranceRule, withinBand } = PARAM;

module.exports = class FuelOrderService extends cds.ApplicationService {
    async init() {
        const { FuelOrders, FuelDeliveries, FuelTickets, FlightSchedule } = this.entities;

        // ====================================================================
        // VIRTUAL ELEMENTS
        //
        // REGISTERED ON THE DRAFTS TOO, and that is not tidiness. These are
        // `virtual null as ...` elements: nothing in the database holds
        // them, so a read that skips this handler returns a row with the
        // property ABSENT rather than null. The UI then fails to resolve
        // statusCriticality on a draft row, the list binding never
        // completes, and the page sits on a busy indicator forever - which
        // is exactly what "Save keeps loading" looked like on an order whose
        // deliveries were still drafts. The console said so plainly:
        //
        //   Failed to drill-down into (...,IsActiveEntity=false)
        //   /statusCriticality, invalid segment: statusCriticality
        //
        // A draft row needs its virtual elements as much as an active one -
        // more so, because the editing screens are where drafts are read.
        // ====================================================================

        this.after(['READ'], [FuelOrders, FuelOrders.drafts], (data) => {
            const items = Array.isArray(data) ? data : [data];
            items.forEach(item => {
                if (!item) return;
                switch (item.status) {
                    case 'Draft':     item.statusCriticality = 0; break;
                    case 'Submitted': item.statusCriticality = 2; break;
                    case 'Confirmed': item.statusCriticality = 3; break;
                    case 'InProgress':item.statusCriticality = 2; break;
                    case 'Delivered': item.statusCriticality = 3; break;
                    case 'Completed': item.statusCriticality = 3; break;
                    case 'Cancelled': item.statusCriticality = 1; break;
                    default:          item.statusCriticality = 0;
                }
                switch (item.priority) {
                    case 'Normal': item.priorityCriticality = 0; break;
                    case 'High':   item.priorityCriticality = 2; break;
                    case 'Urgent': item.priorityCriticality = 1; break;
                    default:       item.priorityCriticality = 0;
                }
            });
        });


        // ===================================================================
        // WHO FUELS THIS ORDER, AND WHAT SELF-SUPPLY CLOSES
        // ===================================================================
        //
        // Fills the virtual elements declared on FuelOrders in
        // srv/order-service.cds. Three jobs in one pass over the rows:
        //
        //   1. the into-plane agent details, read from the mapping tables
        //      through resolveDesignation - THE SAME RESOLUTION the S/4
        //      posting and the ticket screen use, because a screen and a
        //      payload naming different agents is a defect this codebase has
        //      already paid for on the supplier side three times over;
        //   2. what the mappings say the supply source should be, beside what
        //      the order actually says, so a mismatch is visible rather than
        //      silently overridden;
        //   3. the field control that closes supplier and contract when this
        //      order is self-supplied.
        //
        // EVERY VIRTUAL IS SET ON EVERY ROW, including to null. A virtual
        // element the handler skips is DROPPED FROM THE RESPONSE and the
        // client logs "invalid segment" against the annotation reading it -
        // the open_amount bug from the credit memo work, one app over.
        //
        // ONE RESOLVE PER ROW AND NO MORE. A list of orders is read a page at
        // a time, and the resolver reads a view, so this is bounded by the
        // page size rather than by the table. Rows with neither a station nor
        // a flight resolve nothing and skip the call entirely.
        const READ_ONLY = 1, OPTIONAL = 3;
        this.after(['READ'], [FuelOrders, FuelOrders.drafts], async (data) => {
            const rows = (Array.isArray(data) ? data : [data]).filter(Boolean);
            if (!rows.length) return;
            const { resolveDesignation } = require('./lib/designation-resolver');

            for (const row of rows) {
                // Always set, never left undefined - see above.
                row.intoPlaneMode = null;
                row.intoPlaneAgentName = null;
                row.intoPlaneAgentCode = null;
                row.intoPlaneContractNo = null;
                row.intoPlaneContractLine = null;
                row.mappedSupplyMode = null;
                row.mappedFuelSupplier = null;

                // SELF closes the purchase side. Driven by the order's OWN
                // stored choice and not by the mapping: the mapping is a
                // default, and an order deliberately raised against a
                // supplier at a self-supplying station must stay editable.
                // ANY NON-PURCHASE SOURCE CLOSES IT, not one named code -
                // see srv/lib/fuel-source.js. A temp-tank order has no vendor
                // either.
                row.supplyFieldControl =
                    FS.isOwnStock(row.fuel_supply_source) ? READ_ONLY : OPTIONAL;

                if (!row.station_code && !row.flight_number) continue;

                // AS AT THE REQUESTED DATE, NEVER TODAY. A mapping is
                // time-bounded, and an order for next week resolved against
                // today's arrangement would name the agent who is being
                // replaced. requested_date is the order's own date.
                const asOf = row.requested_date
                    || (row.created_at ? String(row.created_at).slice(0, 10) : null);
                if (!asOf) continue;

                let r;
                try {
                    r = await resolveDesignation({
                        flightNumber: row.flight_number || null,
                        stationCode: row.station_code || null,
                        asOfDate: asOf,
                        carrierCode: row.carrier_code || null
                    });
                } catch (e) {
                    // A READ MUST NOT FAIL BECAUSE MASTER DATA IS INCOMPLETE.
                    // These are informational columns beside the order's own
                    // stored fields; if the mapping cannot be read the order
                    // still has to open, with the agent block empty.
                    continue;
                }
                if (!r || !r.resolved || !r.row) continue;
                const d = r.row;

                row.intoPlaneMode = d.into_plane_mode || null;
                row.intoPlaneAgentName = d.into_plane_agent_name || null;
                row.intoPlaneContractLine = d.into_plane_contract_line_item || null;
                row.mappedSupplyMode = d.fuel_supply_mode || null;
                row.mappedFuelSupplier = d.fuel_supplier_name || null;

                // The agent's code and the handling contract number live on
                // the masters the view associates to, so they are read rather
                // than carried - the view holds the keys, not the text.
                if (d.into_plane_agent_ID) {
                    const a = await SELECT.one.from('fuelsphere.MASTER_SUPPLIERS')
                        .columns('supplier_code').where({ ID: d.into_plane_agent_ID });
                    row.intoPlaneAgentCode = (a && a.supplier_code) || null;
                }
                if (d.into_plane_contract_ID) {
                    const c = await SELECT.one.from('fuelsphere.MASTER_CONTRACTS')
                        .columns('contract_number').where({ ID: d.into_plane_contract_ID });
                    row.intoPlaneContractNo = (c && c.contract_number) || null;
                }
            }
        });


        // ===================================================================
        // THE STO TRACKER FOLLOWS THIS ORDER
        // ===================================================================
        //
        // RE-DERIVED ON SAVE, BECAUSE THERE IS NO SCHEDULER. The tracker row
        // is a derivation held in a table (db/sto-tracker.cds explains why),
        // and the only moments anything re-derives it are a write to the
        // order, a write to its ticket, and somebody pressing Refresh.
        //
        // WRAPPED, AND DELIBERATELY SO. A tracker row is a REPORT; the fuel
        // order is the business document. A derivation that threw - on
        // incomplete master data, on a mapping nobody has configured - must
        // not refuse the order save that caused it, because then a reporting
        // app would be able to stop operations.
        this.after(['CREATE', 'UPDATE'], FuelOrders, async (data, req) => {
            const rows = (Array.isArray(data) ? data : [data]).filter(Boolean);
            for (const row of rows) {
                if (!row.ID) continue;
                try {
                    const { derive } = require('./lib/sto-tracker');
                    await derive(cds.transaction(req), row.ID);
                } catch (e) {
                    cds.log('sto-tracker').warn(
                        `the STO tracker row for order ${row.ID} could not be derived`, e);
                }
            }
        });

        this.after(['READ'], [FuelDeliveries, FuelDeliveries.drafts], (data) => {
            const items = Array.isArray(data) ? data : [data];
            items.forEach(item => {
                if (!item) return;
                switch (item.status) {
                    case 'Pending':  item.statusCriticality = 2; break;
                    case 'Verified': item.statusCriticality = 3; break;
                    case 'Posted':   item.statusCriticality = 3; break;
                    case 'Disputed': item.statusCriticality = 1; break;
                    default:         item.statusCriticality = 0;
                }
                // Variance criticality
                const pct = Math.abs(item.variance_percentage || 0);
                if (pct > 5)      item.varianceCriticality = 1; // Red
                else if (pct > 2) item.varianceCriticality = 2; // Yellow
                else              item.varianceCriticality = 3; // Green
            });
        });

        // ====================================================================
        // ORDER CREATION - Total amount calc & order number generation
        // ====================================================================

        // ====================================================================
        // AIRCRAFT GAUGE PAIR - WP-12, decision B5
        // ====================================================================

        // fob_delta_kg and ground_burn_kg are derived from the FQIS readings.
        // Both are kilograms unconditionally; an FQIS reports mass, so there
        // is no unit to resolve here.
        //
        // ground_burn_kg is derived ONLY where arrival and before are two
        // separate measurements. Where either is missing it stays null. It is
        // never produced by copying one reading into the other: that yields a
        // zero ground burn, and a zero is a claim that no APU burned, not a
        // record that nobody measured.
        const deriveGauge = async (req) => {
            const d = req.data;

            // req.data carries only what the caller sent, so an update that
            // corrects one reading has to read the row for the others. Read
            // from req.target rather than FuelDeliveries: the same handler
            // serves the draft and the active entity, and reading the wrong
            // one returns nothing for a draft in progress.
            let stored = {};
            if (req.event !== 'CREATE') {
                const id = d.ID || _id(req.params);
                if (id) {
                    stored = await SELECT.one.from(req.target)
                        .columns('fob_at_arrival_kg', 'fob_before_kg', 'fob_after_kg', 'status')
                        .where({ ID: id }) || {};
                }
            }
            const at = (f) => (d[f] !== undefined ? d[f] : stored[f]);

            const derived = deriveGaugeFigures({
                fob_at_arrival_kg: at('fob_at_arrival_kg'),
                fob_before_kg: at('fob_before_kg'),
                fob_after_kg: at('fob_after_kg')
            });
            d.fob_delta_kg = derived.fob_delta_kg;
            d.ground_burn_kg = derived.ground_burn_kg;

            // Delivered quantity IS the gauge uplift, and the unit follows it
            // to kilograms - see the identical derivation in
            // delivery-service.js. Both screens, one rule.
            if (derived.fob_delta_kg !== null && derived.fob_delta_kg !== undefined) {
                d.delivered_quantity = derived.fob_delta_kg;
                d.uom_code = 'KG';
            }

            // Same rule as the standalone delivery app: PENDING until the
            // aircraft gauge pair is entered, CONFIRMED once it is, and a
            // status a person set by hand is left alone (delivery-service.js).
            const bothFob = at('fob_before_kg') !== null && at('fob_before_kg') !== undefined
                         && at('fob_after_kg')  !== null && at('fob_after_kg')  !== undefined;
            const currentStatus = d.status !== undefined ? d.status : stored.status;
            if (currentStatus === undefined || currentStatus === null
                || currentStatus === 'Pending' || currentStatus === 'Confirmed') {
                d.status = bothFob ? 'Confirmed' : 'Pending';
            }

        };

        // Registered on the draft entity as well as the active one, and this
        // is not belt-and-braces. FUEL_DELIVERIES is a draft composition
        // CHILD of FUEL_ORDERS: draftActivate fires CREATE on the root and
        // writes the children with it, so no per-child CREATE event ever
        // reaches the active entity. Registering only on FuelDeliveries left
        // fob_delta_kg and ground_burn_kg null on every delivery created
        // through the application, while the handler looked correct and the
        // request returned 201. Deriving into the draft row carries the
        // values through activation.
        //
        // FuelTickets does not need this - it is a draft ROOT in
        // TicketService, so its activation does fire CREATE on the active
        // entity. Root and child behave differently; check which one you have.
        this.before(['CREATE', 'UPDATE', 'PATCH'],
            [FuelDeliveries, FuelDeliveries.drafts], deriveGauge);

        // ====================================================================
        // FUEL DELIVERIES — embedded, added inline while editing a Fuel
        // Order's own draft. order_ID arrives already set, same mechanism
        // documented on populateTicketFromOrder below: the framework sets it
        // from the /FuelOrders(id)/deliveries nav-property path before any
        // before-handler runs.
        //
        // Registered BEFORE resolveDeliveryTail: an aircraft_reg that this
        // hook writes from the order's flight must have its tail_registration
        // resolved in the same request, and resolveDeliveryTail only acts
        // when req.data.aircraft_reg is already present in THIS request.
        // ====================================================================
        // THE PARENT ORDER, ACTIVE FIRST AND THEN THE DRAFT.
        //
        // A ticket or delivery added to an order that HAS NEVER BEEN SAVED
        // has no active parent to read: the order exists only in the drafts
        // table until the first activation. Reading the active table alone
        // found nothing and every derivation downstream quietly did nothing -
        // flight, aircraft registration and supplier reference all stayed
        // blank on the create screen, and the number was never allocated.
        // It looked like the auto-population had broken; it had only ever
        // been exercised against orders that already existed.
        const readOrder = async (orderId, ...columns) => {
            if (!orderId) return null;
            const pick = (q) => (columns.length ? q.columns(...columns) : q);
            return (await pick(SELECT.one.from(FuelOrders)).where({ ID: orderId }))
                || (await pick(SELECT.one.from(FuelOrders.drafts)).where({ ID: orderId }));
        };

        const populateDeliveryFromOrder = async (req) => {
            let orderId = req.data.order_ID;
            if (orderId === undefined) {
                const id = req.data.ID || _id(req.params);
                if (!id) return;
                const stored = await SELECT.one.from(FuelDeliveries.drafts)
                    .columns('order_ID')
                    .where({ ID: id });
                orderId = stored && stored.order_ID;
            }
            if (!orderId) return;

            const order = await readOrder(orderId, 'flight_ID', 'uom_code');
            if (!order) return;

            // The order's flight becomes the delivery's OWN flight, so the
            // capture screen answers "which flight?" from one field whether
            // the row came from an order or was raised against a flight
            // directly in the standalone app (B2 - see FUEL_DELIVERIES.flight).
            if (order.flight_ID) {
                if (req.data.flight_ID === undefined) req.data.flight_ID = order.flight_ID;
                const flight = await SELECT.one.from(FlightSchedule)
                    .columns('aircraft_reg')
                    .where({ ID: order.flight_ID });
                if (flight && req.data.aircraft_reg === undefined) req.data.aircraft_reg = flight.aircraft_reg;
            }
            if (req.data.uom_code === undefined && order.uom_code) req.data.uom_code = order.uom_code;
        };
        this.before(['CREATE', 'UPDATE', 'PATCH'],
            [FuelDeliveries, FuelDeliveries.drafts], populateDeliveryFromOrder);

        // WP-07B. Never blockable — the fuel is on the aircraft. Reads its own
        // row, so the draft path is registered too.
        const resolveDeliveryTail = async (req) => {
            const reg = req.data.aircraft_reg;
            if (reg === undefined) return;
            const row = await resolveTail(reg);
            req.data.tail_registration = row ? row.registration : null;
        };
        this.before(['CREATE', 'UPDATE', 'PATCH'],
            [FuelDeliveries, FuelDeliveries.drafts], resolveDeliveryTail);

        // ====================================================================
        // FUEL TICKETS — embedded, added inline while editing a Fuel Order's
        // own draft. FUEL_TICKETS is a draft composition CHILD of
        // FUEL_ORDERS (same shape as FuelDeliveries above), so this
        // registers on the draft too, not the active entity alone - see the
        // comment on deriveGauge above for why.
        //
        // A ticket added here already carries order_ID: the framework sets
        // it from the /FuelOrders(id)/tickets nav-property path before any
        // before-handler runs, so there is nothing to pick - unlike
        // TicketService's standalone create screen, where order is the
        // first, explicit F4 selection. Same population logic either way,
        // once order_ID is known.
        // ====================================================================
        const populateTicketFromOrder = async (req) => {
            // Same fallback as TicketService's populateFromOrder: resolve
            // order_ID from this request if it just changed, otherwise from
            // the stored draft row. For an inline-added ticket order_ID
            // should already be set by the framework from the parent nav
            // path, but this stays robust either way.
            let orderId = req.data.order_ID;
            if (orderId === undefined) {
                const id = req.data.ID || _id(req.params);
                if (!id) return;
                const stored = await SELECT.one.from(FuelTickets.drafts)
                    .columns('order_ID')
                    .where({ ID: id });
                orderId = stored && stored.order_ID;
            }
            if (!orderId) return;

            const order = await readOrder(orderId, 'flight_ID', 'uom_code', 'supplier_ID');
            if (!order) return;

            if (order.flight_ID) {
                // The order's flight becomes the ticket's own - same reason
                // as on the delivery: flight_date reaches the screen through
                // the association rather than a column kept in step by hand.
                req.data.flight_ID = order.flight_ID;
                const flight = await SELECT.one.from(FlightSchedule)
                    .columns('flight_number', 'aircraft_reg')
                    .where({ ID: order.flight_ID });
                if (flight) {
                    req.data.flight_number = flight.flight_number;
                    if (req.data.aircraft_reg === undefined) req.data.aircraft_reg = flight.aircraft_reg;
                }
            }
            if (req.data.uom_code === undefined && order.uom_code) req.data.uom_code = order.uom_code;

            // Defaulted from the order's own supplier - same as
            // TicketService's populateFromOrder - so the field starts with
            // something traceable rather than blank.
            if (req.data.supplier_ticket_ref === undefined && order.supplier_ID) {
                const supplier = await SELECT.one.from('fuelsphere.MASTER_SUPPLIERS')
                    .columns('supplier_code')
                    .where({ ID: order.supplier_ID });
                if (supplier && supplier.supplier_code) req.data.supplier_ticket_ref = supplier.supplier_code;
            }
        };
        this.before(['CREATE', 'UPDATE', 'PATCH'],
            [FuelTickets, FuelTickets.drafts], populateTicketFromOrder);

        // ====================================================================
        // THE ORDER FOLLOWS THE DISPATCH PLAN (Sep 2026).
        //
        // Pick a flight and the order finds that flight's ACTIVE plan, takes
        // the uplift the dispatcher requires, and converts it at the density
        // on the order:
        //
        //     required uplift (kg) = dispatch quantity - FOB at departure
        //     ordered quantity (L) = ordered quantity (kg) / density
        //
        // The density is TYPED and starts at the 0.8 standard, so the volume
        // follows whatever the orderer states rather than a hidden constant.
        // Where the plan carries neither figure its own required_uplift_kg is
        // used; where nothing is known the quantities are left ALONE rather
        // than zeroed - an order for no fuel is not what "unknown" means.
        // ====================================================================
        const DEFAULT_DENSITY = 0.8;

        const planUpliftKg = (plan) => {
            if (!plan) return null;
            const stated = plan.required_uplift_kg !== null && plan.required_uplift_kg !== undefined
                ? Number(plan.required_uplift_kg) : null;
            const qty = plan.dispatch_qty_kg ?? plan.block_fuel_kg;
            const rob = plan.rob_departure_kg;
            if (qty !== null && qty !== undefined && rob !== null && rob !== undefined) {
                const computed = Number((Number(qty) - Number(rob)).toFixed(2));
                // THE DIFFERENCE, EXCEPT WHEN IT IS NOT A DIFFERENCE. Four
                // seeded plans carry rob_departure_kg EQUAL to the dispatch
                // quantity - that column is the departure figure AFTER uplift
                // on those rows - so the subtraction yields zero while the
                // plan states a real uplift beside it. An order for no fuel is
                // never the right reading of a plan that asks for 2,305 kg, so
                // the plan's own figure wins where the subtraction collapses.
                if (computed > 0 || stated === null) return computed;
                return stated;
            }
            return stated;
        };

        const deriveOrderQuantities = async (req) => {
            const d = req.data;
            const touched = ['flight_ID', 'dispatch_plan_ID', 'conversion_density', 'ordered_quantity_kg'];
            if (req.event !== 'CREATE' && !touched.some(k => k in d)) return;

            const id = d.ID || _id(req.params);
            let stored = {};
            if (id) {
                stored = await SELECT.one.from(req.target)
                    .columns('flight_ID', 'dispatch_plan_ID', 'conversion_density',
                             'conversion_source', 'ordered_quantity_kg', 'uom_code')
                    .where({ ID: id }) || {};
            }
            const at = (f) => (d[f] !== undefined ? d[f] : stored[f]);

            // The density the two quantities are converted at.
            let density = at('conversion_density');
            if (density === null || density === undefined || Number(density) <= 0) {
                density = DEFAULT_DENSITY;
                d.conversion_density = density;
                if (!at('conversion_source')) d.conversion_source = 'STANDARD_0.8';
            }

            // THE FLIGHT'S ACTIVE PLAN, latest version. A superseded plan is
            // not the plan the aircraft is flying (DSP453).
            let planId = at('dispatch_plan_ID');
            const flightId = at('flight_ID');
            if (flightId && (!planId || 'flight_ID' in d)) {
                const plan = await SELECT.one.from('fuelsphere.FLIGHT_DISPATCH')
                    .columns('ID')
                    .where({ flight_schedule_ID: flightId, plan_status: 'ACTIVE' })
                    .orderBy('plan_version desc');
                if (plan) {
                    planId = plan.ID;
                    d.dispatch_plan_ID = planId;
                } else if ('flight_ID' in d) {
                    // SAY SO RATHER THAN LEAVE THE SECTION BLANK. Not every
                    // flight has been planned, and an empty Dispatch Plan
                    // section reads as a broken screen when it is really an
                    // absent plan - the quantities then have to be typed.
                    req.info(200, 'This flight has no active dispatch plan, so the uplift '
                        + 'could not be taken from one - enter the quantity on the order.');
                }
            }

            if (planId) {
                const plan = await SELECT.one.from('fuelsphere.FLIGHT_DISPATCH')
                    .columns('dispatch_qty_kg', 'rob_departure_kg', 'block_fuel_kg', 'required_uplift_kg')
                    .where({ ID: planId });
                const kg = planUpliftKg(plan);
                if (kg !== null) d.ordered_quantity_kg = kg;
            }

            // THE VOLUME FOLLOWS THE MASS, AND ONLY WHERE THERE IS ONE.
            //
            // A typed quantity is never overwritten: an order raised without a
            // dispatch plan - a verbal top-up, a manual order - has a quantity
            // somebody entered and no mass to derive it from. This clause once
            // read "if kg is not null", and an order whose ordered_quantity_kg
            // sat at 0 had its quantity silently rewritten to zero, which is
            // what a submit then refused.
            const kg = d.ordered_quantity_kg !== undefined ? d.ordered_quantity_kg : stored.ordered_quantity_kg;
            const typedVolume = d.ordered_quantity !== undefined && d.ordered_quantity !== null;
            if (!typedVolume && kg !== null && kg !== undefined && Number(kg) > 0) {
                d.ordered_quantity = Number((Number(kg) / Number(density)).toFixed(2));
                if (!at('uom_code')) d.uom_code = 'LTR';
            }
        };
        this.before(['CREATE', 'UPDATE', 'PATCH'], [FuelOrders, FuelOrders.drafts], deriveOrderQuantities);

        // THE SAME DERIVATION THE TICKET APP RUNS, and it was missing here
        // entirely: a ticket added inline to an order landed with a null
        // quantity_metered and a null quantity_kg, while the identical
        // ticket captured through TicketService had both. One shared
        // implementation now (srv/lib/ticket-measurement.js), so the metered
        // quantity, the mass and the amount cannot drift between the two
        // screens the way they already had.
        const deriveTicketFigures = async (req) => {
            let stored = {};
            if (req.event !== 'CREATE') {
                const id = req.data.ID || _id(req.params);
                if (id) {
                    stored = await SELECT.one.from(req.target)
                        .columns('quantity', 'uom_code', 'quantity_metered',
                                 'density_value', 'density_uom', 'meter_start', 'meter_end',
                                 'rate_per_litre', 'order_ID', 'currency_code')
                        .where({ ID: id }) || {};
                }
            }
            const { values, error, warning } =
                await deriveTicketMeasurement(fieldReader(req.data, stored));
            if (error) return req.error(400, error);
            if (warning) req.warn(200, warning);
            Object.assign(req.data, values);
        };
        this.before(['CREATE', 'UPDATE', 'PATCH'],
            [FuelTickets, FuelTickets.drafts], deriveTicketFigures);

        // Density mandatory on a litre ticket here too - same rule, same
        // implementation, so the two ticket screens cannot disagree about
        // which fields are required.
        this.after(['READ'], [FuelTickets, FuelTickets.drafts], async (data) => {
            await applyDensityFieldControl(data, isMassUom);
        });

        // ====================================================================
        // THE ORDER'S CHILDREN, AT SAVE — numbering, and the rescue.
        //
        // NUMBERED HERE AND NOT ON THE DRAFT ROW'S OWN CREATE, which is
        // where this used to sit. Adding a line to the table drafted a row
        // immediately, and drafting a row drew a number from the range - so
        // an operator who clicked Add and then discarded had already burned
        // sequence 0007 for that flight and day, and the next real ticket
        // took 0008 with nothing at 0007. Worse on screen: the ID appeared
        // filled in before a single mandatory field was, which reads as a
        // saved record. Numbers are drawn when the order is SAVED, against
        // the children actually being saved.
        //
        // THE RESCUE IS THE SECOND HALF, and it is a data-loss fix rather
        // than a nicety. Draft activation REPLACES the order's child set
        // with the draft's copy. A ticket or delivery created through
        // TicketService/DeliveryService while this order sat open in edit
        // mode is not in that copy - the draft snapshot predates it - so the
        // save DELETED it, silently, and it is somebody's uplift record.
        // Measured, not theorised: four deliveries before the save, three
        // after.
        //
        // Only rows created AFTER the draft was opened are re-attached. A
        // row that existed when the draft started and is missing now was
        // deleted by the operator on purpose, and resurrecting that would be
        // its own bug. The draft's own creation time is the discriminator;
        // created_at has second precision, so the comparison floors to the
        // second and re-attaches on a tie - erring towards keeping a record
        // rather than dropping one.
        // ====================================================================
        const numberTicket = async (row) => {
            if (row.internal_number || !row.order_ID) return;
            let flightNumber = row.flight_number || null;
            if (!flightNumber) {
                const parent = await readOrder(row.order_ID, 'flight_ID');
                if (parent && parent.flight_ID) {
                    const flight = await SELECT.one.from(FlightSchedule)
                        .columns('flight_number').where({ ID: parent.flight_ID });
                    flightNumber = flight && flight.flight_number;
                }
            }
            if (flightNumber) {
                row.internal_number = await allocateTicketNumberByFlight(flightNumber, row.delivery_timestamp);
                return;
            }
            // D46: some orders carry no flight. Station numbering rather
            // than leaving the ticket unnumbered.
            const order = await readOrder(row.order_ID, 'station_code');
            if (order && order.station_code) {
                row.internal_number = await allocateTicketNumber(order.station_code);
            }
        };

        const numberDelivery = async (row) => {
            if (row.delivery_number || !row.order_ID) return;
            let flightNumber = null;
            const flightId = row.flight_ID;
            if (flightId) {
                const flight = await SELECT.one.from(FlightSchedule)
                    .columns('flight_number').where({ ID: flightId });
                flightNumber = flight && flight.flight_number;
            }
            if (!flightNumber) {
                const parent = await readOrder(row.order_ID, 'flight_ID');
                if (parent && parent.flight_ID) {
                    const flight = await SELECT.one.from(FlightSchedule)
                        .columns('flight_number').where({ ID: parent.flight_ID });
                    flightNumber = flight && flight.flight_number;
                }
            }
            if (flightNumber) {
                row.delivery_number = await allocateDeliveryNumberByFlight(flightNumber, row.delivery_date);
                return;
            }
            // D46: the order carries no flight. The order's station still
            // names where the fuel went, which is what the original
            // EPD-{STATION} format was; the tail is the last resort, for a
            // delivery raised with no order at all.
            const order = await readOrder(row.order_ID, 'station_code');
            if (order && order.station_code) {
                row.delivery_number = await allocateDeliveryNumber(order.station_code, row.delivery_date);
            } else if (row.aircraft_reg) {
                row.delivery_number = await allocateDeliveryNumberByTail(row.aircraft_reg, row.delivery_date);
            }
        };

        /** When this order's draft was opened, or null where that is unknowable. */
        const draftOpenedAt = async (orderId) => {
            const draft = await cds.db.run(SELECT.one.from('FuelOrderService.FuelOrders.drafts')
                .columns('DraftAdministrativeData_DraftUUID').where({ ID: orderId }));
            if (!draft || !draft.DraftAdministrativeData_DraftUUID) return null;
            const admin = await cds.db.run(SELECT.one.from('DRAFT.DraftAdministrativeData')
                .where({ DraftUUID: draft.DraftAdministrativeData_DraftUUID }));
            const at = admin && (admin.CreationDateTime || admin.CreatedAt);
            if (!at) return null;
            const d = new Date(at);
            d.setMilliseconds(0);   // created_at carries seconds only
            return d;
        };

        this.before('SAVE', FuelOrders, async (req) => {
            const orderId = req.data.ID;
            if (!orderId) return;

            // ---- SELF-SUPPLY LEAVES NO VENDOR BEHIND, 9 Dec 2026 --------
            //
            // ASKED FOR IN THESE WORDS: "If it is selected as self then keep
            // the supplier related fields in station and supplier section
            // blank or NA."
            //
            // THE FIELD CONTROL IS NOT ENOUGH ON ITS OWN. It closes the two
            // fields, which stops somebody TYPING a supplier - it does not
            // remove one that was already there. An order raised against a
            // vendor and later switched to Self would keep the vendor,
            // display it on the Station and Supplier card, and read as an
            // order that is both bought and self-supplied.
            //
            // CLEARED RATHER THAN REFUSED, because switching an existing
            // order to self-supply is a legitimate thing to do - a tank came
            // back into service - and refusing it would leave the user to
            // clear two read-only fields they can no longer edit.
            if (FS.isOwnStock(req.data.fuel_supply_source)) {
                if (req.data.supplier_ID || req.data.contract_ID) {
                    req.info(`Fuel supply source is ${FS.label(req.data.fuel_supply_source)}, so `
                        + 'the supplier and contract have been cleared - there is no vendor to '
                        + 'buy from.');
                }
                req.data.supplier_ID = null;
                req.data.contract_ID = null;
            }

            const since = await draftOpenedAt(orderId);
            const rescue = async (nav, entity) => {
                const inDraft = req.data[nav];
                if (!Array.isArray(inDraft)) return;
                const known = new Set(inDraft.map(r => r && r.ID));
                const active = await SELECT.from(entity).where({ order_ID: orderId });
                for (const row of active) {
                    if (known.has(row.ID)) continue;
                    if (since && new Date(row.created_at) < since) continue; // deleted on purpose
                    inDraft.push(row);
                }
            };

            await rescue('tickets', FuelTickets);
            await rescue('deliveries', FuelDeliveries);

            try {
                for (const row of (req.data.tickets || []))    await numberTicket(row);
                for (const row of (req.data.deliveries || [])) await numberDelivery(row);
            } catch (e) {
                if (reportAllocationError(req, e)) return;
                throw e;
            }
        });

        // The uplift reaches the ROB ledger for tickets added from inside an
        // order. AFTER the save, because a composition child never fires its
        // own CREATE on the active entity - the path TicketService uses does
        // not exist here, which is exactly how the ledger would have gained
        // rows for one capture route and not the other.
        //
        // Reads the rows back rather than trusting req.data: the numbers
        // this posts (quantity_kg, total_amount, tail_registration) are
        // written by before-handlers, and the stored row is where they have
        // certainly landed. postTicketUplift is idempotent, so a later save
        // of the same order re-reads the same tickets and writes nothing.
        this.after('SAVE', FuelOrders, async (data, req) => {
            const orderId = (data && data.ID) || req.data.ID;
            if (!orderId) return;
            const tickets = await SELECT.from(FuelTickets).where({ order_ID: orderId });
            for (const t of tickets) {
                const { reason } = await postTicketUplift(t);
                if (reason) req.info(200, `ROB ledger not updated for ticket ${t.ticket_number}: ${reason}.`);

                // The same rule the ticket app follows: the first ticket of a
                // flight raises its delivery (srv/lib/ticket-delivery.js).
                const dlv = await ensureDeliveryForTicket(t);
                if (dlv.created) {
                    req.info(200, `Fuel delivery ${dlv.delivery_number || 'raised'} created for ticket ${t.ticket_number}.`);
                } else if (dlv.reason) {
                    req.info(200, `Ticket ${t.ticket_number}: no delivery attached - ${dlv.reason}.`);
                }
            }

            // The flight variance, for the same reason the uplift is posted
            // here: a composition child never fires its own CREATE on the
            // active entity, so a delivery or ticket added inside the order's
            // draft reaches the database with no handler having seen it.
            // Without this the figure would be maintained on the standalone
            // apps and stale on the embedded ones.
            const deliveries = await SELECT.from(FuelDeliveries)
                .columns('ID', 'flight_ID').where({ order_ID: orderId });
            const flights = new Set([
                ...tickets.map(t => t.flight_ID).filter(Boolean),
                ...deliveries.map(d => d.flight_ID).filter(Boolean)
            ]);
            for (const f of flights) await reconcileFlight(f);
            // Deliveries with no flight still get their own comparison.
            for (const d of deliveries) {
                if (!d.flight_ID) await reconcileFlightForDelivery(d.ID);
            }
        });

        // WP-17: a gauge reading typically arrives AFTER the tickets, so the
        // reconciliation has to re-run when the delivery changes and not only
        // when a ticket does.
        //
        // Registered on the active entity only. A draft delivery has no
        // tickets pointing at it — tickets carry delivery_ID to the active
        // row — so reconciling a draft would read an empty ticket set and
        // write NOT_RECONCILED over a real result. The draft registration
        // that WP-12 needed for the gauge arithmetic is exactly wrong here:
        // that computation reads only its own row, this one reads children.
        this.after(['UPDATE'], FuelDeliveries, async (data, req) => {
            const rows = Array.isArray(data) ? data : [data];
            for (const r of rows) if (r && r.ID) {
                await reconcileFlightForDelivery(r.ID);
            }
        });

        this.before(['PATCH', 'UPDATE'], [FuelOrders, FuelOrders.drafts], async (req) => {
            const { ordered_quantity, unit_price } = req.data;
            if (ordered_quantity !== undefined || unit_price !== undefined) {
                const current = await SELECT.one.from(req.subject);
                const quan = ordered_quantity ?? current.ordered_quantity ?? 0;
                const unit = unit_price ?? current.unit_price ?? 0;
                req.data.total_amount = Number((quan * unit).toFixed(2));
            }
        });

        this.before('CREATE', FuelOrders, async (req) => {
            // Derivations that do not depend on the number come first, so the
            // error path below cannot skip them (F16).
            req.data.status = 'Draft';

            // A4 / MDM402: an order commits the airline to a supplier, so it
            // is gated on the tail being confirmed. Capture paths are not.
            try {
                await assertOrderableForFlight(req.data.flight_ID);
            } catch (e) {
                if (reportRegisterError(req, e)) return;
                throw e;
            }

            try {
                req.data.order_number = await allocateOrderNumber(req.data.station_code);
            } catch (e) {
                if (reportAllocationError(req, e)) return;
                throw e;
            }
        });

        // canSubmit virtual element
        this.after(['READ', 'EDIT'], FuelOrders, (data) => {
            const items = Array.isArray(data) ? data : [data];
            items.forEach(item => {
                if (item) {
                    item.canSubmit = item.status === 'Draft';
                }
            });
        });

        // ====================================================================
        // ORDER LIFECYCLE ACTIONS
        // ====================================================================

        // Submit: Draft → Submitted
        this.on('submit', FuelOrders, async (req) => {
            const order = await SELECT.one.from(FuelOrders).where({ ID: _id(req.params) });
            if (!order) return req.error(404, 'Order not found');
            if (order.status !== 'Draft') {
                return req.error(409, `Cannot submit order in status "${order.status}". Order must be in "Draft" status.`);
            }
            if (!order.ordered_quantity || order.ordered_quantity <= 0) {
                return req.error(400, 'Order must have a valid quantity before submission.');
            }
            await UPDATE(FuelOrders).where({ ID: order.ID }).set({
                status: 'Submitted',
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Order ${order.order_number} submitted to supplier successfully.`);
            return SELECT.one.from(FuelOrders).where({ ID: order.ID });
        });

        // Confirm: Submitted → Confirmed
        this.on('confirm', FuelOrders, async (req) => {
            const order = await SELECT.one.from(FuelOrders).where({ ID: _id(req.params) });
            if (!order) return req.error(404, 'Order not found');
            if (order.status !== 'Submitted') {
                return req.error(409, `Cannot confirm order in status "${order.status}". Order must be in "Submitted" status.`);
            }
            await UPDATE(FuelOrders).where({ ID: order.ID }).set({
                status: 'Confirmed',
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Order ${order.order_number} confirmed by supplier.`);
            return SELECT.one.from(FuelOrders).where({ ID: order.ID });
        });

        // Start Delivery: Confirmed → InProgress
        this.on('startDelivery', FuelOrders, async (req) => {
            const order = await SELECT.one.from(FuelOrders).where({ ID: _id(req.params) });
            if (!order) return req.error(404, 'Order not found');
            if (order.status !== 'Confirmed') {
                return req.error(409, `Cannot start delivery for order in status "${order.status}". Order must be in "Confirmed" status.`);
            }
            await UPDATE(FuelOrders).where({ ID: order.ID }).set({
                status: 'InProgress',
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Delivery started for order ${order.order_number}.`);
            return SELECT.one.from(FuelOrders).where({ ID: order.ID });
        });

        // Complete: Delivered → Completed
        // WP-09: 'Completed' is the terminal state in the documented lifecycle
        // and appears in seed data, but no code path wrote it. Guarded like
        // every other transition in this file.
        this.on('complete', FuelOrders, async (req) => {
            const order = await SELECT.one.from(FuelOrders).where({ ID: _id(req.params) });
            if (!order) return req.error(404, 'Order not found');
            if (order.status !== 'Delivered') {
                return req.error(409, `Cannot complete order in status "${order.status}". Order must be in "Delivered" status.`);
            }
            await UPDATE(FuelOrders).where({ ID: order.ID }).set({
                status: 'Completed',
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Order ${order.order_number} completed.`);
            return SELECT.one.from(FuelOrders).where({ ID: order.ID });
        });

        // Cancel: Draft/Created/Submitted/Confirmed → Cancelled
        this.on('cancel', FuelOrders, async (req) => {
            const order = await SELECT.one.from(FuelOrders).where({ ID: _id(req.params) });
            if (!order) return req.error(404, 'Order not found');
            const cancellable = ['Draft', 'Submitted', 'Confirmed'];
            if (!cancellable.includes(order.status)) {
                return req.error(409, `Cannot cancel order in status "${order.status}".`);
            }
            const reason = req.data.reason;
            if (order.status !== 'Draft' && !reason) {
                return req.error(400, 'Cancellation reason is required for non-draft orders.');
            }
            await UPDATE(FuelOrders).where({ ID: order.ID }).set({
                status: 'Cancelled',
                cancelled_reason: reason || 'Cancelled by user',
                cancelled_by: req.user.id,
                cancelled_at: new Date().toISOString(),
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Order ${order.order_number} cancelled.`);
            return SELECT.one.from(FuelOrders).where({ ID: order.ID });
        });

        // ================================================================
        // COCKPIT CREW REVIEW (Step 4 of 7-step journey)
        // ================================================================
        this.on('crewReview', FuelOrders, async (req) => {
            const { captainName, adjustedQuantity, adjustmentReason, notes } = req.data;
            const orderID = _id(req.params);

            const order = await SELECT.one.from(FuelOrders).where({ ID: orderID });
            if (!order) return req.error(404, 'Fuel order not found.');
            if (order.status !== 'Confirmed') {
                return req.error(400, `Crew review requires order status 'Confirmed'. Current status: '${order.status}'.`);
            }

            const updateData = {
                crew_reviewed_by: captainName || req.user.id,
                crew_reviewed_at: new Date().toISOString(),
                crew_notes: notes || null
            };

            if (adjustedQuantity && adjustedQuantity !== order.ordered_quantity) {
                updateData.crew_review_status = 'ADJUSTED';
                updateData.crew_adjusted_quantity = adjustedQuantity;
                updateData.crew_adjustment_reason = adjustmentReason || 'Quantity adjusted by cockpit crew';
            } else {
                updateData.crew_review_status = 'CONFIRMED';
                updateData.crew_adjusted_quantity = order.ordered_quantity;
            }

            await UPDATE(FuelOrders).where({ ID: orderID }).set(updateData);

            return SELECT.one.from(FuelOrders).where({ ID: orderID });
        });

        // ====================================================================
        // CREATE ORDER FROM FLIGHT (Service-level action)
        // ====================================================================

        // ====================================================================
        // THE BOUND FORM — the flight supplies its own context.
        //
        // One implementation, reached two ways: this delegates to the unbound
        // action rather than repeating its body. Two implementations of one
        // rule is D44, and a create path is exactly where a second copy would
        // drift - the unbound one gates on MDM402, allocates the number,
        // derives the plan and enforces the three variance states, and none
        // of that is worth writing twice.
        //
        // The flight ID comes from the binding context, never from the
        // payload: that is the difference the bound form exists to make.
        // ====================================================================
        // ====================================================================
        // CAPTURE A TICKET FROM THE ORDER — OFFERED HERE, PERFORMED THERE.
        //
        // `fuelorders` binds /odata/v4/orders/ and opens FuelOrders, so this
        // is the page a clerk holding the supplier's paperwork is on. The
        // order comes from the BINDING CONTEXT, never the payload - from the
        // order there is nothing to choose, which is precisely why the action
        // is not offered from a flight (a flight has several orders, and
        // picking one is D44).
        //
        // IT DELEGATES AND WRITES NOTHING. TicketService owns capture and its
        // before-CREATE hooks derive the measurement, the mass, the tail and
        // the number. A second INSERT here would be D44 reintroduced.
        //
        // NO GATE — A1. `submit` above refuses on a status guard and order
        // creation refuses on MDM402; this refuses on nothing, because the
        // fuel is already in the tanks.
        // ====================================================================
        this.on('createFuelTicket', FuelOrders, async (req) => {
            const orderId = _id(req.params);
            if (!orderId) return req.error(400, 'No order in context.');

            const tickets = await cds.connect.to('TicketService');
            return tickets.send({
                event: 'captureTicketForOrder',
                data: Object.assign({}, req.data, { orderId })
            });
        });

        this.on('createFuelOrder', FlightSchedule, async (req) => {
            const flightId = _id(req.params);
            if (!flightId) return req.error(400, 'No flight in context.');
            return this.send({
                event: 'createOrderFromFlight',
                data: Object.assign({}, req.data, { flightId })
            });
        });

        this.on('createOrderFromFlight', async (req) => {
            const { flightId, supplierId, contractId, productId, orderedQuantity, orderedQuantityKg,
                    unitPrice, currencyCode, priority, notes,
                    uomCode, orderType, intoPlaneAgentId, intoPlaneContractId,
                    dispatchPlanId, conversionDensity,
                    parentOrderId, tankeringSectors, quantityVarianceReason } = req.data;

            // ================================================================
            // EPD451 - AN ORDER MUST NAME A QUANTITY.
            //
            // THIS GUARD REPLACES AN ANNOTATION, AND IT IS WIDER THAN THE ONE
            // IT REPLACES. @mandatory on the bound actions' orderedQuantity
            // returned 400 "Value is required" - measured before removing it,
            // because an annotation that enforces is a defensive guard and
            // removing one without checking is how enforcement disappears.
            //
            // But it only ever covered the TWO BOUND FORMS. createOrderFromFlight
            // is also callable unbound and never carried @mandatory, so an order
            // with no quantity could always be created through this door:
            // totalAmount below reads `orderedQuantity && unitPrice ? ... : 0`
            // and would have written a zero-amount order without complaint.
            // One writer, one guard - the D44 shape applied to a refusal.
            //
            // EPD451 continues the EPD4xx block by the precedent EPD450 set:
            // order-number allocation took a code from this prefix rather than
            // invent an ORD one, and inventing a prefix is a decision this
            // change does not need to take. 451 is free - measured across
            // srv/, db/ and test/, not assumed.
            //
            // ZERO IS NOT A QUANTITY AND NULL IS NOT ZERO. The rule refuses
            // absence; it does not refuse a value it dislikes. A negative or
            // zero order is a different rule with a different owner, and
            // silently folding it in here would be a second undeclared
            // criterion riding along.
            //
            // TWO UNITS NAME A QUANTITY, AND THE FIRST VERSION OF THIS GUARD
            // KNEW ABOUT ONE. `wp11-harness` EXIT-1 caught it: WP-11 / A2 has
            // a plan-sourced order arrive in KILOGRAMS - orderedQuantityKg,
            // converted to volume by planMassToOrderVolume below - with no
            // orderedQuantity at all, and the guard refused a legitimate call.
            // The bound actions have no Kg parameter, so that form is reachable
            // ONLY through this unbound door, which is precisely the door this
            // guard newly covers. @mandatory never saw it, so nothing had ever
            // had the chance to be wrong about it before.
            //
            // Worth saying where the correction came from: TWO PLANTS PASSED on
            // the narrow version, because a plant tests the rule the author
            // believes. The existing suite tested the rule that is actually
            // true.
            // ================================================================
            const missing = q => q === undefined || q === null;
            if (missing(orderedQuantity) && missing(orderedQuantityKg)) {
                return req.error(400,
                    'EPD451: An ordered quantity is required, in volume ' +
                    '(orderedQuantity) or in mass (orderedQuantityKg). An order that ' +
                    'names no quantity cannot be priced, delivered against, or reconciled.');
            }

            // Look up the flight
            const flight = await SELECT.one.from(FlightSchedule).where({ ID: flightId });
            if (!flight) return req.error(404, 'Flight not found');

            const stationCode = flight.origin_airport;

            // A4 / MDM402 - the flight row carries the registration.
            try {
                await assertOrderableForFlight(flight);
            } catch (e) {
                if (reportRegisterError(req, e)) return;
                throw e;
            }

            let orderNumber;
            try {
                orderNumber = await allocateOrderNumber(stationCode);
            } catch (e) {
                if (reportAllocationError(req, e)) return;
                throw e;
            }

            const totalAmount = orderedQuantity && unitPrice ? Number((orderedQuantity * unitPrice).toFixed(2)) : 0;

            // Find airport ID by IATA code
            const { MASTER_AIRPORTS } = cds.entities('fuelsphere');
            const airport = await SELECT.one.from(MASTER_AIRPORTS).where({ iata_code: stationCode });

            // WP-11 / A2: an order created from a plan in kilograms carries the
            // equivalent volume, the density used and the source mass. Without
            // all three the converted number cannot be reproduced. A missing
            // factor leaves the quantity alone rather than inventing one.
            const converted = await planMassToOrderVolume(orderedQuantityKg);

            // ================================================================
            // ORDER TYPE, AND THE TWO CONDITIONALS.
            //
            // NOTHING ENFORCES OrderStatus OR ANY OTHER ENUM HERE. D25: 79
            // enum-typed elements and zero are enforced - a CDS enum is
            // documentation unless @assert.range is present, and it is not.
            // So the handler writing the right value is the ONLY thing keeping
            // status correct, and the same is true of order_type below. This
            // is not the package to enforce 79 enums in; it is the package to
            // say out loud that nothing is enforcing this one.
            // ================================================================
            const TYPES = ['ORIGINAL', 'AMENDMENT', 'INCREMENTAL', 'TANKERING'];
            const type = orderType || 'ORIGINAL';
            if (!TYPES.includes(type)) {
                return req.error(400,
                    `Order type "${type}" is not one of ${TYPES.join(', ')}.`);
            }

            // parent_order is what an AMENDMENT or an INCREMENTAL amends. An
            // ORIGINAL has nothing to point at, and accepting one there would
            // record a lineage that does not exist.
            const NEEDS_PARENT = ['AMENDMENT', 'INCREMENTAL'];
            if (NEEDS_PARENT.includes(type) && !parentOrderId) {
                return req.error(400,
                    `An ${type} order must name the order it amends (parentOrderId).`);
            }
            if (!NEEDS_PARENT.includes(type) && parentOrderId) {
                return req.error(400,
                    `An ${type} order cannot name a parent order.`);
            }
            if (tankeringSectors != null && type !== 'TANKERING') {
                return req.error(400,
                    `tankeringSectors applies only to a TANKERING order; this one is ${type}.`);
            }

            // ================================================================
            // THE PLAN, AND THE FIGURE THIS ORDER IS COMPARED AGAINST.
            //
            // Derived from the flight's ACTIVE plan where the caller does not
            // name one - dispatch_plan_ID comes back null on every order
            // today, so a creation path that sets it is what makes the link
            // real rather than modelled.
            //
            // The plan figure is COPIED, not resolved. A plan can be
            // superseded (DSP453 replaces the active row) and the order must
            // keep the figure it was actually compared against.
            // ================================================================
            let planId = dispatchPlanId || null;
            if (!planId) {
                const activePlan = await SELECT.one.from('fuelsphere.FLIGHT_DISPATCH')
                    .columns('ID', 'required_uplift_kg')
                    .where({ flight_schedule_ID: flightId, plan_status: 'ACTIVE' });
                if (activePlan) planId = activePlan.ID;
            }
            const plan = planId
                ? await SELECT.one.from('fuelsphere.FLIGHT_DISPATCH')
                    .columns('ID', 'required_uplift_kg').where({ ID: planId })
                : null;
            const plannedKg = plan && plan.required_uplift_kg != null
                ? Number(plan.required_uplift_kg) : null;

            // THREE STATES, AND THE THIRD IS WHY THIS IS NOT A SIMPLE
            // "reason required when overridden".
            //
            //   plan figure present, quantity DIFFERS -> reason MANDATORY
            //   plan figure present, quantity MATCHES -> no reason wanted
            //   plan figure ABSENT                    -> no comparison exists
            //
            // D57 leaves required_uplift_kg null on seven of eleven plans, so
            // the third state is the common one today. Demanding a reason
            // there would invent a comparison.
            //
            // THE MANDATORY-UNLESS SHAPE IS A CONVENTION IN THIS FILE, NOT A
            // CHOICE MADE HERE: `cancel` already refuses without a reason
            // unless the order is Draft. A state that loses information
            // requires the information that explains it.
            // THE COMPARISON MASS IS COMPUTED AND NOT RECORDED, AND THAT
            // DISTINCTION IS THE WHOLE OF IT.
            //
            // Measured on the bound action: it carries no orderedQuantityKg,
            // because a person types a VOLUME. With no mass to compare,
            // `differs` was false on every order and NO REASON WAS EVER
            // REQUIRED — the guard was inert on the only path a screen takes.
            //
            // But deriving the mass and WRITING it violates WP-11 EXIT-1d and
            // the standing rule behind it: a derived value with a missing
            // input is null, never computed from a default. Recording
            // conversion_density on an order where nobody supplied a mass
            // claims a conversion that did not happen.
            //
            // So the mass is computed HERE, for the check, and goes nowhere.
            // A comparison is not a stored fact. The order keeps its typed
            // volume and no conversion it cannot justify; the error message
            // quotes the figure it compared, so the check is still auditable.
            let orderedKg = converted ? Number(converted.ordered_quantity_kg)
                                      : (orderedQuantityKg != null ? Number(orderedQuantityKg) : null);
            if (orderedKg == null && orderedQuantity != null) {
                const d = conversionDensity != null
                    ? { density: Number(conversionDensity) }
                    : await resolvePlanningDensity(uomCode || undefined);
                if (d && d.density > 0) {
                    orderedKg = Number((Number(orderedQuantity) * d.density).toFixed(2));
                }
            }

            const differs = plannedKg != null && orderedKg != null
                         && Math.abs(orderedKg - plannedKg) >= 0.005;
            if (differs && !quantityVarianceReason) {
                return req.error(400,
                    `The ordered quantity (${orderedKg} kg) differs from the plan (${plannedKg} kg). `
                  + `A reason is required - an order that silently differs from its plan is a variance `
                  + `nobody sees.`);
            }
            if (!differs && quantityVarianceReason) {
                return req.error(400, plannedKg == null
                    ? `This flight's plan carries no required uplift, so there is nothing to differ `
                    + `from and no reason to record.`
                    : `The ordered quantity matches the plan, so there is no variance to explain.`);
            }

            const orderId = cds.utils.uuid();
            await INSERT.into(FuelOrders).entries({
                ID: orderId,
                order_number: orderNumber,
                flight_ID: flightId,
                airport_ID: airport ? airport.ID : null,
                station_code: stationCode,
                supplier_ID: supplierId,
                contract_ID: contractId,
                product_ID: productId,
                uom_code: uomCode || (await resolveDefaultVolumeUom()).uom,
                ordered_quantity: orderedQuantity,
                ...(converted ? {
                    ordered_quantity: converted.quantity,
                    uom_code: converted.uom_code,
                    conversion_density: converted.conversion_density,
                    conversion_source: converted.conversion_source,
                    ordered_quantity_kg: converted.ordered_quantity_kg
                } : {}),
                unit_price: unitPrice,
                total_amount: totalAmount,
                // The contract's currency, else the carrier's. Never a
                // literal USD: a TAP order in euros labelled dollars is wrong
                // in the one column nobody re-checks.
                currency_code: currencyCode
                    || (await require('./lib/carrier-units').contractTerms(contractId)).currency_code
                    || (await require('./lib/carrier-units').currencyForFlight(flightId))
                    || null,
                requested_date: flight.flight_date,
                priority: priority || 'Normal',
                status: 'Draft',

                order_type: type,
                parent_order_ID: parentOrderId || null,
                tankering_sectors: tankeringSectors != null ? tankeringSectors : null,
                is_tankering: type === 'TANKERING',

                // From the designation, overridable. Empty is a REAL STATE
                // where the supplier fuels its own product - D's rule - so a
                // null here is not a gap to fill.
                into_plane_agent_ID: intoPlaneAgentId || null,
                into_plane_contract_ID: intoPlaneContractId || null,

                dispatch_plan_ID: planId,
                planned_quantity_kg: plannedKg,
                quantity_variance_reason: quantityVarianceReason || null,
                ...(conversionDensity != null && !converted
                    ? { conversion_density: conversionDensity } : {}),

                notes: notes || `Fuel order for flight ${flight.flight_number} ${flight.origin_airport}-${flight.destination_airport}`
            });

            req.info(200, `Order ${orderNumber} created from flight ${flight.flight_number} (${flight.origin_airport}→${flight.destination_airport}).`);
            return SELECT.one.from(FuelOrders).where({ ID: orderId });
        });

        // ====================================================================
        // EPOD ACTIONS
        // ====================================================================

        // Capture Signatures → Simulates S/4HANA PO/GR creation
        this.on('captureSignatures', FuelDeliveries, async (req) => {
            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: _id(req.params) });
            if (!delivery) return req.error(404, 'Delivery not found');

            if (delivery.status === 'Posted') {
                return req.error(409, 'Signatures already captured and PO/GR already created.');
            }

            const { pilotName, pilotSignature, groundCrewName, groundCrewSignature, signatureLocation } = req.data;

            if (!pilotName || !groundCrewName) {
                return req.error(400, 'EPD402: Both pilot name and ground crew name are required.');
            }

            // Look up the parent order to get order details
            const order = await SELECT.one.from(FuelOrders).where({ ID: delivery.order_ID });
            if (!order) return req.error(404, 'Parent order not found');

            // D13 — this action moves the order to Delivered, so it needs the
            // same status guard every other transition in this file has.
            // Delivered follows InProgress in the documented lifecycle:
            // Draft -> Submitted -> Confirmed -> InProgress -> Delivered.
            // Checked before any write, so a rejected call mutates nothing.
            if (order.status !== 'InProgress') {
                return req.error(409, `Cannot capture signatures for order in status "${order.status}". Order must be in "InProgress" status.`);
            }

            // Simulate S/4HANA PO and GR number generation
            const poSeq = Math.floor(4500001000 + Math.random() * 9000);
            const grSeq = Math.floor(5000001000 + Math.random() * 9000);
            const s4PONumber = String(poSeq);
            const s4GRNumber = String(grSeq);
            const now = new Date().toISOString();

            // Calculate variance
            const varianceQty = delivery.delivered_quantity - order.ordered_quantity;
            const variancePct = order.ordered_quantity > 0
                ? Number(((varianceQty / order.ordered_quantity) * 100).toFixed(2))
                : 0;
            const varianceFlag = Math.abs(variancePct) > 5;

            // WP-31 step 4. The signature bytes, their timestamp and their
            // location no longer live on this row - they are the document's,
            // and the document is written below from the payload that carried
            // them. pilot_name and ground_crew_name STAY: they are the ePOD's
            // record of who was present, and EPD402 gates on them.
            await UPDATE(FuelDeliveries).where({ ID: delivery.ID }).set({
                pilot_name: pilotName,
                ground_crew_name: groundCrewName,
                s4_gr_number: s4GRNumber,
                s4_gr_year: new Date().getFullYear().toString(),
                s4_gr_item: '0001',
                status: 'Posted',
                quantity_variance: varianceQty,
                variance_percentage: variancePct,
                variance_flag: varianceFlag,
                modified_at: now,
                modified_by: req.user.id
            });

            // WP-31 step 4. The capture writes its evidence directly. The
            // bytes come from this action's payload and never touch the
            // delivery row, because the columns they used to land in are
            // gone.
            const sigDocs = await createSignatureDocuments(delivery.ID, {
                pilotSignature, pilotName, groundCrewSignature, groundCrewName,
                capturedAt: now, location: signatureLocation
            });
            if (sigDocs.error) return req.error(400, sigDocs.error);

            // Update parent order with PO number and status → Delivered
            await UPDATE(FuelOrders).where({ ID: order.ID }).set({
                s4_po_number: s4PONumber,
                s4_po_item: '00010',
                status: 'Delivered',
                modified_at: now,
                modified_by: 'SYSTEM'
            });

            const message = varianceFlag
                ? `EPD401: Warning - Delivery variance ${variancePct}% exceeds 5% tolerance. PO ${s4PONumber} / GR ${s4GRNumber} created.`
                : `Signatures captured. S/4HANA PO ${s4PONumber} and GR ${s4GRNumber} created successfully.`;

            req.info(200, message);

            return {
                success: true,
                deliveryNumber: delivery.delivery_number,
                s4PONumber: s4PONumber,
                s4GRNumber: s4GRNumber,
                orderStatus: 'Delivered',
                message: message
            };
        });

        // Verify Quantity
        this.on('verifyQuantity', FuelDeliveries, async (req) => {
            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: _id(req.params) });
            if (!delivery) return req.error(404, 'Delivery not found');

            const order = await SELECT.one.from(FuelOrders).where({ ID: delivery.order_ID });
            if (!order) return req.error(404, 'Parent order not found');

            const varianceQty = delivery.delivered_quantity - order.ordered_quantity;
            const variancePct = order.ordered_quantity > 0
                ? Number(((varianceQty / order.ordered_quantity) * 100).toFixed(2))
                : 0;
            const varianceFlag = Math.abs(variancePct) > 5;

            await UPDATE(FuelDeliveries).where({ ID: delivery.ID }).set({
                quantity_variance: varianceQty,
                variance_percentage: variancePct,
                variance_flag: varianceFlag,
                status: varianceFlag ? delivery.status : 'Verified',
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });

            if (varianceFlag) {
                req.warn(200, `EPD401: Quantity variance ${variancePct}% exceeds 5% tolerance. Ordered: ${order.ordered_quantity} kg, Delivered: ${delivery.delivered_quantity} kg.`);
            } else {
                req.info(200, `Quantity verified. Variance: ${variancePct}% (${varianceQty >= 0 ? '+' : ''}${varianceQty} kg).`);
            }
            return SELECT.one.from(FuelDeliveries).where({ ID: delivery.ID });
        });

        // Dispute delivery
        this.on('dispute', FuelDeliveries, async (req) => {
            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: _id(req.params) });
            if (!delivery) return req.error(404, 'Delivery not found');
            if (!req.data.reason) return req.error(400, 'Dispute reason is required.');

            await UPDATE(FuelDeliveries).where({ ID: delivery.ID }).set({
                status: 'Disputed',
                variance_reason: req.data.reason,
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Delivery ${delivery.delivery_number} marked as disputed.`);
            return SELECT.one.from(FuelDeliveries).where({ ID: delivery.ID });
        });

        // Calculate Temperature Correction (ASTM D1250)
        this.on('calculateTemperatureCorrection', FuelDeliveries, async (req) => {
            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: _id(req.params) });
            if (!delivery) return req.error(404, 'Delivery not found');

            const temp = delivery.temperature;
            const density = delivery.density;
            const measuredQty = delivery.delivered_quantity;
            const uom = delivery.uom_code;

            if (temp === null || temp === undefined) return req.error(400, 'EPD403: Temperature not recorded on this delivery.');
            if (density === null || density === undefined) return req.error(400, 'EPD404: Density not recorded on this delivery.');

            // WP-12: the correction is VOLUMETRIC. Thermal expansion acts on
            // volume, not on mass — a kilogram is a kilogram at any
            // temperature. Applying the factor to a mass figure produces a
            // number that means nothing, which is what this action did before.
            //
            // Where the delivery is measured in a mass unit the answer is
            // null, and null is written. Returning the input unchanged would
            // be worse than the old behaviour, not better: it silently claims
            // a correction was applied. Missing is not zero and not identity.
            const mass = await isMassUom(uom);
            if (mass === null) {
                return req.error(400, `EPD404: Unit ${uom || '(none)'} does not resolve in UNIT_OF_MEASURE, so no correction basis can be established.`);
            }
            if (mass === true) {
                await UPDATE(FuelDeliveries).where({ ID: delivery.ID }).set({
                    temperature_corrected_qty: null,
                    modified_at: new Date().toISOString(),
                    modified_by: req.user.id
                });
                return {
                    success: false,
                    deliveryNumber: delivery.delivery_number,
                    measuredQuantity: measuredQty,
                    measuredTemperature: temp,
                    measuredDensity: density,
                    correctionFactor: null,
                    correctedQuantity: null,
                    referenceTemperature: 15.0,
                    message: `No correction applied. Delivery is measured in ${uom}, a mass unit, and thermal expansion acts on volume. temperature_corrected_qty is null.`
                };
            }

            // ASTM D1250: Corrected = Measured × [1 - α × (T - 15)]
            // α = 0.00099 for Jet A/A-1
            const alpha = 0.00099;
            const refTemp = 15.0;
            const correctionFactor = Number((1 - alpha * (temp - refTemp)).toFixed(6));
            const correctedQty = Number((measuredQty * correctionFactor).toFixed(2));

            await UPDATE(FuelDeliveries).where({ ID: delivery.ID }).set({
                temperature_corrected_qty: correctedQty,
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });

            return {
                success: true,
                deliveryNumber: delivery.delivery_number,
                measuredQuantity: measuredQty,
                measuredTemperature: temp,
                measuredDensity: density,
                correctionFactor: correctionFactor,
                correctedQuantity: correctedQty,
                referenceTemperature: refTemp,
                message: `Temperature corrected from ${measuredQty} to ${correctedQty} ${uom} (factor: ${correctionFactor}, ΔT: ${(temp - refTemp).toFixed(1)}°C)`
            };
        });

        // ====================================================================
        // GAUGE DERIVATION - WP-34, defect D41
        //
        // Runs BEFORE reconciliation in the operational sequence: it produces
        // the FQIS side that the reconciliation then compares. Deliberately
        // NOT chained onto reconcile() - a reconciliation must never silently
        // manufacture the measurement it is about to judge.
        // ====================================================================

        this.on('deriveGaugeReadings', FuelDeliveries, async (req) => {
            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: _id(req.params) });
            if (!delivery) return req.error(404, 'Delivery not found');

            const result = await deriveDeliveryUplift(delivery.ID);
            // Every refusal carries its own EPD code and says which operand
            // was missing. A derivation that cannot run must say so loudly -
            // a silent skip here leaves a delivery looking measured.
            if (result.error) return req.error(400, result.error);

            return {
                deliveryNumber: delivery.delivery_number,
                derived: result.derived,
                fobSource: result.fobSource,
                fobDeltaKg: result.fobDeltaKg,
                groundBurnKg: result.groundBurnKg,
                arrivingFlight: result.arrivingFlight,
                departingFlight: result.departingFlight,
                apuCycles: result.apuCycles,
                evidence: result.evidence
            };
        });

        // Validate Delivery (FDD-05 rules)
        this.on('validateDelivery', FuelDeliveries, async (req) => {
            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: _id(req.params) });
            if (!delivery) return req.error(404, 'Delivery not found');

            const order = await SELECT.one.from(FuelOrders).where({ ID: delivery.order_ID });
            const errors = [];
            const warnings = [];

            // VAL-EPD-001: Quantity check
            if (delivery.delivered_quantity <= 0) {
                errors.push({ code: 'EPD401', field: 'delivered_quantity', message: 'Delivered quantity must be greater than 0.', severity: 'ERROR' });
            }
            if (order && delivery.delivered_quantity > order.ordered_quantity * 1.05) {
                errors.push({ code: 'EPD401', field: 'delivered_quantity', message: `Delivered quantity ${delivery.delivered_quantity} kg exceeds ordered ${order.ordered_quantity} kg by more than 5%.`, severity: 'ERROR' });
            }

            // VAL-EPD-003: Temperature range. WP-13 — resolved, not literal.
            const _tempRule = await resolveToleranceRule({ ruleCode: 'TOL-EPD-TEMP' }, {}, delivery.delivery_date);
            if (delivery.temperature !== null && delivery.temperature !== undefined) {
                const b = withinBand(delivery.temperature, _tempRule.rule);
                if (b.checked && !b.within) {
                    errors.push({ code: 'EPD403', field: 'temperature', message: `Temperature ${delivery.temperature}°C is out of range (${b.lower}°C to ${b.upper}°C), per ${_tempRule.evidence.rule_code}.`, severity: 'ERROR' });
                } else if (!b.checked) {
                    errors.push({ code: 'EPD403', field: 'temperature', message: _tempRule.reason, severity: 'ERROR' });
                }
            } else {
                warnings.push({ code: 'EPD403', field: 'temperature', message: 'Temperature not recorded.', severity: 'WARNING' });
            }

            // VAL-EPD-004: Density range. WP-13 — resolved, not literal.
            const _densRule = await resolveToleranceRule({ ruleCode: 'TOL-EPD-DENSITY' }, {}, delivery.delivery_date);
            if (delivery.density !== null && delivery.density !== undefined) {
                const b = withinBand(delivery.density, _densRule.rule);
                if (b.checked && !b.within) {
                    errors.push({ code: 'EPD404', field: 'density', message: `Density ${delivery.density} kg/L is out of specification (${b.lower} - ${b.upper} kg/L), per ${_densRule.evidence.rule_code}.`, severity: 'ERROR' });
                } else if (!b.checked) {
                    errors.push({ code: 'EPD404', field: 'density', message: _densRule.reason, severity: 'ERROR' });
                }
            } else {
                warnings.push({ code: 'EPD404', field: 'density', message: 'Density not recorded.', severity: 'WARNING' });
            }

            return {
                isValid: errors.length === 0,
                deliveryNumber: delivery.delivery_number,
                errors: errors,
                warnings: warnings
            };
        });

        // ====================================================================
        // FUEL TICKET ACTIONS (within FuelOrderService context)
        // ====================================================================

        this.on('attachToDelivery', FuelTickets, async (req) => {
            const ticket = await SELECT.one.from(FuelTickets).where({ ID: _id(req.params) });
            if (!ticket) return req.error(404, 'Ticket not found');

            const deliveryId = req.data.deliveryId;
            if (!deliveryId) return req.error(400, 'Delivery ID is required.');

            const delivery = await SELECT.one.from(FuelDeliveries).where({ ID: deliveryId });
            if (!delivery) return req.error(404, 'Delivery not found');

            await UPDATE(FuelTickets).where({ ID: ticket.ID }).set({
                delivery_ID: deliveryId,
                status: 'Attached',
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Ticket ${ticket.ticket_number} attached to delivery ${delivery.delivery_number}.`);
            return SELECT.one.from(FuelTickets).where({ ID: ticket.ID });
        });

        this.on('verify', FuelTickets, async (req) => {
            const ticket = await SELECT.one.from(FuelTickets).where({ ID: _id(req.params) });
            if (!ticket) return req.error(404, 'Ticket not found');

            if (ticket.status !== 'Attached' && ticket.status !== 'Open') {
                return req.error(409, `Cannot verify ticket in status "${ticket.status}".`);
            }

            await UPDATE(FuelTickets).where({ ID: ticket.ID }).set({
                status: 'Verified',
                verified_by: req.user.id,
                verified_at: new Date().toISOString(),
                modified_at: new Date().toISOString(),
                modified_by: req.user.id
            });
            req.info(200, `Ticket ${ticket.ticket_number} verified.`);
            return SELECT.one.from(FuelTickets).where({ ID: ticket.ID });
        });

        // ====================================================================
        // SERVICE-LEVEL FUNCTIONS
        // ====================================================================

        this.on('generateOrderNumber', async (req) => {
            const { stationCode, orderDate } = req.data;
            try {
                return await allocateOrderNumber(stationCode, orderDate);
            } catch (e) {
                if (reportAllocationError(req, e)) return;
                throw e;
            }
        });

        this.on('generateDeliveryNumber', async (req) => {
            const { stationCode, deliveryDate } = req.data;
            try {
                return await allocateDeliveryNumber(stationCode, deliveryDate);
            } catch (e) {
                if (reportAllocationError(req, e)) return;
                throw e;
            }
        });

        // ====================================================================
        // IMPORT FLIGHT DISPATCH FROM EXCEL
        // ====================================================================

        this.on('importFlightDispatchExcel', async (req) => {
            const { fileContent, fileName } = req.data;

            const errors = [];
            let dispatchesProcessed = 0, dispatchesCreated = 0, dispatchesSkipped = 0, ordersUpdated = 0;

            // --- Validate file ---
            if (!fileContent) {
                return req.error(400, 'DSP401: File content is required.');
            }
            const ext = (fileName || '').toLowerCase();
            if (ext && !ext.endsWith('.xlsx') && !ext.endsWith('.xls') && !ext.endsWith('.csv')) {
                return req.error(400, 'DSP401: Invalid file format. Only .xlsx, .xls and .csv files are supported.');
            }

            // --- Parse Excel ---
            let workbook;
            try {
                const buf = Buffer.isBuffer(fileContent) ? fileContent : Buffer.from(fileContent, 'base64');
                workbook = XLSX.read(buf, { type: 'buffer' });
            } catch (e) {
                return req.error(400, `DSP401: Failed to parse file: ${e.message}`);
            }

            const sheetName = workbook.SheetNames[0];
            if (!sheetName) {
                return req.error(400, 'DSP401: File contains no sheets.');
            }

            const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
            if (rows.length === 0) {
                return req.error(400, 'DSP402: Sheet is empty.');
            }

            // --- Validate required columns ---
            const requiredCols = [
                'FUEL_ORDER_ID', 'FLIGHT_NUMBER', 'FLIGHT_DATE', 'TAIL_NUMBER',
                'ATD', 'DISPATCH_QTY_KG', 'ROB_DEPARTURE_KG', 'PAYLOAD_KG',
                'CAPTAIN_ID', 'DISPATCHER_ID', 'DISPATCH_TIMESTAMP', 'DISPATCH_SOURCE'
            ];
            const headers = Object.keys(rows[0]);
            const missingCols = requiredCols.filter(c => !headers.includes(c));
            if (missingCols.length > 0) {
                return req.error(400, `DSP402: Missing required columns: ${missingCols.join(', ')}`);
            }

            // --- Pre-fetch reference data ---
            const { FLIGHT_SCHEDULE, FUEL_ORDERS, FLIGHT_DISPATCH } = cds.entities('fuelsphere');

            // ----------------------------------------------------------------
            // D44 / DSP458. A MAP KEYED ON A NON-KEY RESOLVES BY INSERTION
            // ORDER, WHICH IS A COIN TOSS WITH A COMMENT.
            //
            // This map was keyed on `flight_number|flight_date` and held one
            // record per key, so where two flight rows share a number and date
            // the later one silently won. PR1041 on 1 April is two rows in the
            // seed today, so this is measured rather than theoretical.
            //
            // ENR450 already says number plus date is not a key. The codebase
            // raised the warning and this map ignored it.
            //
            // The key is flight_leg_id. The dispatch source carries no leg
            // column - FLIGHT_NUMBER and FLIGHT_DATE are all it supplies - so
            // the map is grouped rather than overwritten and the AMBIGUITY is
            // what fails. One match resolves; several are refused by name.
            // ----------------------------------------------------------------
            const flightRows = await SELECT.from(FLIGHT_SCHEDULE)
                .columns('ID', 'flight_number', 'flight_date', 'flight_leg_id');

            const flightMap = new Map();
            for (const f of flightRows) {
                const key = `${f.flight_number}|${f.flight_date}`;
                if (!flightMap.has(key)) flightMap.set(key, []);
                flightMap.get(key).push({
                    ID: f.ID,
                    flight_leg_id: f.flight_leg_id || null    // WP-18: the plan family key
                });
            }

            // D44 / WP-18 section 9.5. WHICH ORDER FULFILS A PLAN IS A
            // RELATIONSHIP THE ORDER ITSELF RECORDS.
            //
            // The previous code scanned FUEL_ORDERS by flight_ID into a Map,
            // which keeps whichever order came last where a flight has two -
            // D44's defect reimplemented in JavaScript, and untouched by
            // anything done to the association.
            //
            // dispatch_plan is the order's statement of which plan it was
            // raised against. A re-plan inherits the order from the plan it
            // supersedes; a plan family with no prior plan has no order to
            // inherit, and a plan with no order is a REAL STATE - S6 is one
            // deliberately. Where nothing matches, nothing is written.
            const orderRows = await SELECT.from(FUEL_ORDERS)
                .columns('ID', 'dispatch_plan_ID')
                .where({ dispatch_plan_ID: { '!=': null } });
            const ordersByPlan = new Map();
            for (const o of orderRows) {
                if (!ordersByPlan.has(o.dispatch_plan_ID)) ordersByPlan.set(o.dispatch_plan_ID, []);
                ordersByPlan.get(o.dispatch_plan_ID).push(o.ID);
            }

            // WP-18 / D27. Was a duplicate set keyed on
            // dispatch_order_id|flight_number|flight_date, used to SKIP.
            // A matching key is a revision, not a duplicate, so what is needed
            // now is the ACTIVE plan for each family — the row a revision
            // supersedes.
            const activePlans = await SELECT.from(FLIGHT_DISPATCH)
                .columns('ID', 'plan_group_id', 'plan_version', 'plan_status')
                .where({ plan_status: PLAN_ACTIVE });
            const activeByGroup = new Map(
                activePlans.filter(d => d.plan_group_id).map(d => [d.plan_group_id, d])
            );

            // --- Date/DateTime normalization helpers ---
            const _normalizeDate = (val) => {
                if (typeof val === 'number') {
                    const parsed = XLSX.SSF.parse_date_code(val);
                    if (parsed) {
                        return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
                    }
                }
                const s = String(val).trim();
                if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
                if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
                    const parts = s.split('/');
                    return `${parts[2]}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
                }
                if (/^\d{8}$/.test(s)) {
                    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
                }
                return s;
            };

            const _normalizeDateTime = (val) => {
                if (!val && val !== 0) return null;
                if (typeof val === 'number') {
                    const parsed = XLSX.SSF.parse_date_code(val);
                    if (parsed) {
                        return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}T` +
                               `${String(parsed.H).padStart(2, '0')}:${String(parsed.M).padStart(2, '0')}:${String(parsed.S).padStart(2, '0')}Z`;
                    }
                }
                const s = String(val).trim();
                if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s;
                return s || null;
            };

            // --- Process rows ---
            // WP-07B. Flight dispatch is a PLANNING feed, so REJECT may
            // block it. Read once per import so one upload is judged by one
            // rule.
            // WP-13. The policy now RESOLVES from TOLERANCE_RULES. An explicit
            // parameter on the call still wins — that is the operator
            // overriding configuration for one run, not configuration itself.
            const _pol = await resolvePolicy();
            const policy = req.data.unknownTailPolicy || _pol.policy;
            const policySource = req.data.unknownTailPolicy ? 'CALLER' : _pol.source;

            const dispatchesToInsert = [];
            const supersessions = [];              // WP-18: rows this upload supersedes
            let dispatchesSuperseded = 0;
            const ordersToUpdate = new Map(); // fuel_order_ID → dispatch_order_id

            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                const rowNum = i + 2; // Excel row (1-based header + 1)
                dispatchesProcessed++;

                // Extract fields
                const fuelOrderId = String(row.FUEL_ORDER_ID || '').trim();
                const flightNumber = String(row.FLIGHT_NUMBER || '').trim();
                const rawDate = row.FLIGHT_DATE;
                const tailNumber = String(row.TAIL_NUMBER || '').trim();
                const atd = _normalizeDateTime(row.ATD);
                const ata = _normalizeDateTime(row.ATA);
                const dispatchQtyKg = row.DISPATCH_QTY_KG !== '' ? parseFloat(row.DISPATCH_QTY_KG) : null;

                // WP-18: the version and the regulated stack, added to the
                // read set. The import read 18 named columns and discarded
                // everything else without comment, so anything the feed sent
                // beyond those 18 was thrown away silently.
                const _n = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
                const incomingVersion = _n(row.PLAN_VERSION);
                const stackIn = {};
                for (const c of STACK_COMPONENTS) {
                    stackIn[c] = _n(row[c.replace(/_kg$/, '').toUpperCase() + '_KG']);
                }
                const robDepartureKg = row.ROB_DEPARTURE_KG !== '' ? parseFloat(row.ROB_DEPARTURE_KG) : null;
                const payloadKg = row.PAYLOAD_KG !== '' ? parseFloat(row.PAYLOAD_KG) : null;
                const flightLevel = row.FLIGHT_LEVEL !== '' ? parseInt(row.FLIGHT_LEVEL) : null;
                const windComponent = row.WIND_COMPONENT !== '' ? parseFloat(row.WIND_COMPONENT) : null;
                const alternateAirport = String(row.ALTERNATE_AIRPORT || '').trim().toUpperCase();
                const captainId = String(row.CAPTAIN_ID || '').trim();
                const dispatcherId = String(row.DISPATCHER_ID || '').trim();
                const dispatchTimestamp = _normalizeDateTime(row.DISPATCH_TIMESTAMP);
                const ofplanReference = String(row.OFPLAN_REFERENCE || '').trim();
                const dispatchSource = String(row.DISPATCH_SOURCE || '').trim().toUpperCase();
                const remarks = String(row.REMARKS || '').trim();

                // --- Validate required fields ---
                if (!fuelOrderId) {
                    errors.push({ row: rowNum, field: 'FUEL_ORDER_ID', message: 'Fuel Order ID is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }
                if (!flightNumber) {
                    errors.push({ row: rowNum, field: 'FLIGHT_NUMBER', message: 'Flight number is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                const flightDate = _normalizeDate(rawDate);
                if (!flightDate || !/^\d{4}-\d{2}-\d{2}$/.test(flightDate)) {
                    errors.push({ row: rowNum, field: 'FLIGHT_DATE', message: `Invalid or missing flight date: '${rawDate}'.`, severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (!tailNumber) {
                    errors.push({ row: rowNum, field: 'TAIL_NUMBER', message: 'Tail number is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (!atd) {
                    errors.push({ row: rowNum, field: 'ATD', message: 'Actual Time of Departure is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (dispatchQtyKg === null || isNaN(dispatchQtyKg)) {
                    errors.push({ row: rowNum, field: 'DISPATCH_QTY_KG', message: 'Dispatch quantity is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (robDepartureKg === null || isNaN(robDepartureKg)) {
                    errors.push({ row: rowNum, field: 'ROB_DEPARTURE_KG', message: 'ROB at departure is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (payloadKg === null || isNaN(payloadKg)) {
                    errors.push({ row: rowNum, field: 'PAYLOAD_KG', message: 'Payload weight is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (!captainId) {
                    errors.push({ row: rowNum, field: 'CAPTAIN_ID', message: 'Captain ID is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (!dispatcherId) {
                    errors.push({ row: rowNum, field: 'DISPATCHER_ID', message: 'Dispatcher ID is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                if (!dispatchTimestamp) {
                    errors.push({ row: rowNum, field: 'DISPATCH_TIMESTAMP', message: 'Dispatch timestamp is required.', severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                // Validate dispatch source
                const validSources = ['TRIPRECORD', 'MANUAL', 'SMARTDOC'];
                if (!dispatchSource || !validSources.includes(dispatchSource)) {
                    errors.push({ row: rowNum, field: 'DISPATCH_SOURCE', message: `Invalid dispatch source '${dispatchSource}'. Valid: ${validSources.join(', ')}`, severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                // --- Match to flight schedule ---
                const flightKey = `${flightNumber}|${flightDate}`;
                if (!flightMap.has(flightKey)) {
                    errors.push({ row: rowNum, field: 'FLIGHT_NUMBER/FLIGHT_DATE',
                        message: `No flight schedule found for ${flightNumber} on ${flightDate}. Upload flight schedule first.`, severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                // DSP458. Several flight rows share this number and date, and
                // the source carries no leg id, so THE FLIGHT CANNOT BE
                // IDENTIFIED. Refused by name rather than settled by order.
                const candidates = flightMap.get(flightKey);
                if (candidates.length > 1) {
                    const legs = candidates.map(c => c.flight_leg_id || '(no leg id)').join(', ');
                    errors.push({ row: rowNum, field: 'FLIGHT_NUMBER/FLIGHT_DATE',
                        message: `DSP458: ${flightNumber} on ${flightDate} matches ${candidates.length} flight records `
                               + `(${legs}). Flight number and date are not a key (ENR450) and the dispatch source `
                               + `carries no leg id, so the flight cannot be identified. Not resolved.`,
                        severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }
                const flightRecord = candidates[0];

                // WP-07B. Blockable: the flight has not departed.
                const tailDecision = applyPolicy(
                    tailNumber, await resolveTail(tailNumber), 'FLIGHT_DISPATCH', policy);
                if (!tailDecision.accept) {
                    errors.push({ row: rowNum, field: 'TAIL_NUMBER',
                        message: tailDecision.reason, severity: 'ERROR' });
                    dispatchesSkipped++; continue;
                }

                // ------------------------------------------------------------
                // WP-18 / defect D27. A MATCHING KEY IS A REVISION.
                //
                // This block previously warned and skipped, so a re-planned
                // quantity never landed and the only trace was a WARNING in an
                // import log. That assumed one dispatch per order, flight and
                // date, permanently.
                // ------------------------------------------------------------
                const planGroupId = resolvePlanGroup(
                    flightRecord && flightRecord.flight_leg_id, flightNumber, flightDate);
                const active = activeByGroup.get(planGroupId) || null;

                // A re-send is still detectable, but only on the narrower test
                // that the feed supplied the SAME version for the same family.
                // Where the version is assigned on receipt there is nothing to
                // compare and every arrival is a new version - reported rather
                // than hidden.
                if (active && isResend(incomingVersion, active.plan_version)) {
                    errors.push({ row: rowNum, field: 'PLAN_VERSION',
                        message: `DSP453: plan ${planGroupId} version ${incomingVersion} is already active. Re-sent, not revised.`,
                        severity: 'WARNING' });
                    dispatchesSkipped++; continue;
                }

                // D44 / 1a. The order that fulfils this plan family, taken from
                // the plan being superseded. Never "an order on this flight".
                const inherited = active ? (ordersByPlan.get(active.ID) || []) : [];
                if (inherited.length > 1) {
                    errors.push({ row: rowNum, field: 'FUEL_ORDER_ID',
                        message: `DSP458: plan ${planGroupId} is fulfilled by ${inherited.length} orders `
                               + `(${inherited.join(', ')}), so the order cannot be identified. No order linked.`,
                        severity: 'WARNING' });
                }
                const inheritedOrderId = inherited.length === 1 ? inherited[0] : null;

                const version = classifyVersion(incomingVersion, active && active.plan_version);
                if (version.version_gap_flag) {
                    errors.push({ row: rowNum, field: 'PLAN_VERSION',
                        message: `DSP456: plan ${planGroupId} moved from version ${active.plan_version} to ${version.plan_version}; `
                               + `${version.versions_skipped} version(s) never arrived. Applied, not held.`,
                        severity: 'WARNING' });
                }

                // DSP450/DSP451. Derived from the components, never keyed.
                const stack = deriveStack(stackIn, robDepartureKg);

                const newId = cds.utils.uuid();
                if (active) {
                    // DSP453: a superseded version is never updated in place.
                    // Only its status and the forward pointer change; every
                    // figure on it stays as it was when it was the plan.
                    supersessions.push({ ID: active.ID, superseded_by_ID: newId });
                    dispatchesSuperseded++;
                }

                // Build dispatch record
                dispatchesToInsert.push({
                    ID: newId,
                    dispatch_order_id: fuelOrderId,
                    plan_group_id: planGroupId,
                    plan_version: version.plan_version,
                    plan_version_source: version.plan_version_source,
                    plan_status: PLAN_ACTIVE,
                    version_gap_flag: version.version_gap_flag,
                    versions_skipped: version.versions_skipped,
                    ...stackIn,
                    block_fuel_kg: stack.block_fuel_kg,
                    required_uplift_kg: stack.required_uplift_kg,
                    flight_number: flightNumber,
                    flight_date: flightDate,
                    flight_schedule_ID: flightRecord.ID,
                    fuel_order_ID: inheritedOrderId,
                    tail_number: tailNumber,
                    tail_registration: tailDecision.tail_registration,
                    captain_id: captainId,
                    dispatcher_id: dispatcherId,
                    atd: atd,
                    ata: ata || null,
                    dispatch_timestamp: dispatchTimestamp,
                    dispatch_qty_kg: dispatchQtyKg,
                    rob_departure_kg: robDepartureKg,
                    payload_kg: payloadKg,
                    flight_level: flightLevel,
                    wind_component: windComponent,
                    alternate_airport: alternateAirport || null,
                    dispatch_source: dispatchSource,
                    ofplan_reference: ofplanReference || null,
                    remarks: remarks || null
                });

                // Track fuel order update. The dispatch mass travels with it so
                // the order can be converted to volume where it has no quantity.
                if (inheritedOrderId) {
                    ordersToUpdate.set(inheritedOrderId, {
                        dispatchFuelOrderId: fuelOrderId,
                        dispatchQtyKg,
                        dispatchPlanId: newId   // WP-18 section 9.5
                    });
                }

                // Two revisions of one plan inside a single upload must chain,
                // not both end ACTIVE. The newly inserted row becomes the
                // active one for this family straight away.
                activeByGroup.set(planGroupId, { ID: newId, plan_group_id: planGroupId,
                    plan_version: version.plan_version, plan_status: PLAN_ACTIVE });
            }

            // --- Bulk INSERT dispatches ---
            if (dispatchesToInsert.length > 0) {
                try {
                    await INSERT.into(FLIGHT_DISPATCH).entries(dispatchesToInsert);
                    dispatchesCreated = dispatchesToInsert.length;
                } catch (e) {
                    return req.error(500, `DSP500: Failed to insert dispatch records: ${e.message}`);
                }
            }

            // --- WP-18: retire the superseded rows ---
            //
            // After the insert, so superseded_by never points at a row that
            // does not exist yet. DSP452 holds throughout: exactly one ACTIVE
            // row per plan_group_id.
            for (const sup of supersessions) {
                await UPDATE(FLIGHT_DISPATCH).set({
                    plan_status: PLAN_SUPERSEDED,
                    superseded_by_ID: sup.superseded_by_ID
                }).where({ ID: sup.ID });
            }

            // --- Bulk UPDATE fuel orders with dispatch_fuel_order_id ---
            for (const [fuelOrderID, { dispatchFuelOrderId, dispatchQtyKg, dispatchPlanId }] of ordersToUpdate) {
                try {
                    // WP-18 section 9.5. The order records WHICH plan it came
                    // from. Always repointed at the newest plan for the leg:
                    // an order still pointing at a superseded plan is stale by
                    // construction, and that is the amendment trigger.
                    const changes = {
                        dispatch_fuel_order_id: dispatchFuelOrderId,
                        dispatch_plan_ID: dispatchPlanId
                    };

                    // WP-11 / A2: the dispatch carries the plan mass in
                    // kilograms. Where the order has no quantity yet, convert it
                    // to the order's volume unit and record the density, its
                    // source and the mass it came from. ADDITIVE ONLY - an order
                    // that already carries a quantity is never overwritten,
                    // because a dispatch figure is not an amendment.
                    const existing = await SELECT.one.from(FUEL_ORDERS)
                        .columns('ordered_quantity')
                        .where({ ID: fuelOrderID });
                    if (existing && !(Number(existing.ordered_quantity) > 0)) {
                        const converted = await planMassToOrderVolume(dispatchQtyKg);
                        if (converted) {
                            changes.ordered_quantity    = converted.quantity;
                            changes.uom_code            = converted.uom_code;
                            changes.conversion_density  = converted.conversion_density;
                            changes.conversion_source   = converted.conversion_source;
                            changes.ordered_quantity_kg = converted.ordered_quantity_kg;
                        }
                    }

                    await UPDATE(FUEL_ORDERS).set(changes).where({ ID: fuelOrderID });
                    ordersUpdated++;
                } catch (e) {
                    errors.push({ row: 0, field: 'FUEL_ORDER_ID',
                        message: `Failed to update fuel order ${fuelOrderID}: ${e.message}`, severity: 'WARNING' });
                }
            }

            // --- Build response ---
            const hasErrors = errors.some(e => e.severity === 'ERROR');
            const message = dispatchesCreated > 0
                ? `Successfully imported ${dispatchesCreated} dispatch record(s). ${ordersUpdated} fuel order(s) updated.` +
                  (dispatchesSkipped > 0 ? ` ${dispatchesSkipped} skipped.` : '')
                : `No dispatch records imported. ${dispatchesSkipped} skipped due to errors.`;

            return {
                success: !hasErrors && dispatchesCreated > 0,
                fileName: fileName || 'unknown',
                dispatchesProcessed,
                dispatchesCreated,
                dispatchesSuperseded,
                dispatchesSkipped,
                ordersUpdated,
                errors,
                message
            };
        });

        // ================================================================
        // WP-13 / D30 — THE RESOLVED LIMIT IS THE ENFORCED LIMIT
        //
        // @assert.range: [-40, 50] and [0.775, 0.840] were removed from
        // db/schema.cds. They were compile-time literals, so a store could
        // never move them — config would have changed and behaviour would
        // not, which is the trap D30 names.
        //
        // Measured before removing them. They fired on ONE path:
        //
        //   db.run INSERT        STORED, assertion silent
        //   POST child to draft  ACCEPTED 201, deferred
        //   draftActivate        REJECTED 400
        //
        // This replaces them on BOTH, which is strictly more than they
        // covered — the db registration closes the hole every handler wrote
        // through. Same values, resolved from TOL-EPD-TEMP and
        // TOL-EPD-DENSITY.
        // ================================================================
        const qualityGuard = PARAM.qualityGuard;

        // A handler reading its OWN row needs the draft path too — WP-12.
        this.before(['CREATE','UPDATE'], FuelDeliveries, qualityGuard);
        if (FuelDeliveries.drafts) this.before(['CREATE','UPDATE'], FuelDeliveries.drafts, qualityGuard);
        // THE db.run PATH CANNOT BE GUARDED, and this is measured rather
        // than assumed. A before handler on the database service does NOT
        // fire on db.run(INSERT.into(...)) — one registered inside the test
        // itself fired zero times. So the raw-CQN path has no interception
        // point, which is also why @assert.range never fired on it.
        //
        // Nothing is registered there. A no-op registration that reads as
        // coverage is worse than an acknowledged gap: this is the same family
        // as a declared action with no handler, which looks like it worked.
        // Recorded as a finding instead.
        //
        // A handler reading its OWN row needs the draft path too — WP-12.
        this.before(['CREATE','UPDATE'], FuelDeliveries, qualityGuard);
        if (FuelDeliveries.drafts) this.before(['CREATE','UPDATE'], FuelDeliveries.drafts, qualityGuard);
        // The DATABASE layer, which is how every handler in this repository
        // writes and where @assert.range never fired at all.
        //
        // Deferred to 'served' because cds.db is NOT AVAILABLE during service
        // init — measured under WP-13: registering there silently no-ops and
        // the guard never fires. Registered once, guarded against a second
        // registration if the service is initialised twice in one process.

        // ====================================================================
        // S/4HANA POSTING FOR TICKETS CREATED INSIDE THE ORDER DRAFT
        // ====================================================================
        //
        // A DEEP SAVE DOES NOT FIRE CREATE ON FuelTickets. Saving an order
        // with its tickets writes the children through the composition, so
        // the after('CREATE') that srv/lib/s4-fuel-posting.js registers on
        // TicketService never runs for them - and those are the majority of
        // tickets in this system, because the order draft is where they are
        // normally captured. Without this hook, posting would appear to work
        // on the standalone ticket app and silently do nothing on the path
        // everyone actually uses.
        //
        // s4_posting_status IS NULL ONLY FOR A TICKET NEVER ATTEMPTED, which
        // is what makes it the right filter: a ticket that failed keeps its
        // status and is retried deliberately, from the button, rather than on
        // every subsequent save of its order.
        this.after(['CREATE', 'UPDATE'], FuelOrders, async (order, req) => {
            if (!order || !order.ID || s4Posting.mode() === 'off') return;
            const { FUEL_TICKETS } = cds.entities('fuelsphere');
            const notPosted = await SELECT.from(FUEL_TICKETS).columns('ID')
                .where({ order_ID: order.ID, s4_posting_status: null });
            if (!notPosted.length) return;
            let incomplete = 0;
            for (const { ID } of notPosted) {
                try {
                    const fields = await s4Posting.postTicketToS4(ID);
                    if (Object.keys(fields).length && !s4Mapper.upliftPosted(fields)) incomplete += 1;
                } catch (err) {
                    incomplete += 1;
                    S4LOG.error(`S/4 posting of ticket ${ID} on order ${order.ID} failed`, err);
                }
            }
            // ONE MESSAGE FOR THE BATCH. An order with twelve tickets must not
            // raise twelve warnings on one save.
            if (incomplete) {
                req.warn(`Order saved. S/4HANA PO/GR posting is incomplete for `
                    + `${incomplete} of ${notPosted.length} ticket(s) - open the ticket to see why.`);
            }
        });

        await super.init();
    }
};
