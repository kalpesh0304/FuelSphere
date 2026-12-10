/**
 * service-rate.js - the rate an into-plane handling line is checked against.
 *
 * WHY THIS EXISTS (10 Dec 2026). An into-plane agent bills a SERVICE per litre
 * put in the wing. The invoice checks and the line comparison had only one
 * reference price available for any line - the fuel order's unit price, or
 * the ticket's fuel amount - so every handling line was compared with the
 * price of the FUEL: 0.0165 USD/L against 1.3053 USD/L, -98.7%, the HARD rung
 * of the price ladder. Every one of the 750-odd seeded handling lines gated
 * its invoice and every into-plane invoice read as a price mismatch with no
 * variance anywhere on it.
 *
 * THE REFERENCE IS THE AGENT'S CONTRACT, in this order:
 *
 *   1. the into-plane contract the ORDER names (FUEL_ORDERS.into_plane_contract)
 *   2. the one active contract of the INVOICING SUPPLIER that carries a
 *      service rate and is valid on the invoice date
 *
 * Step 2 is what makes the check reachable for orders raised before the
 * order carried the agent - the vendor issued the invoice, so its contract
 * is the one that prices it.
 *
 * TWO CANDIDATES IS NO ANSWER. Where the supplier has two rated contracts
 * live on the date, this returns null rather than pick one: a check against
 * an arbitrarily chosen rate is a verdict nobody can defend, and the caller
 * records the line as not compared - which a reader can act on - instead.
 */
'use strict';

const cds = require('@sap/cds');
const { SELECT } = cds.ql;

const CONTRACTS = 'fuelsphere.MASTER_CONTRACTS';
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const day = (v) => (v ? String(v).slice(0, 10) : null);

/** INTO_PLANE is the only charge priced by a service contract today. */
const isServiceCharge = (chargeType) => chargeType === 'INTO_PLANE';

function live(c, on) {
    if (c.is_active === false || c.is_active === 0) return false;
    if (num(c.service_rate) === null) return false;
    if (!on) return true;
    return (!c.valid_from || day(c.valid_from) <= on) && (!c.valid_to || day(c.valid_to) >= on);
}

function shape(c, source) {
    return {
        rate: num(c.service_rate),
        uom: c.uom_code || 'LTR',
        currency: c.currency_code || null,
        contract_ID: c.ID,
        contract_number: c.contract_number,
        source
    };
}

/**
 * @param {object} p
 * @param {object} [p.order]      the resolved fuel order (into_plane_contract_ID read)
 * @param {string} [p.supplierId] the invoicing supplier
 * @param {string} [p.asOf]       the invoice date
 * @returns {Promise<object|null>} { rate, uom, currency, contract_number, source } or null
 */
async function serviceRateFor({ order = null, supplierId = null, asOf = null } = {}, tx) {
    const db = tx || cds.db;
    const on = day(asOf);

    if (order && order.into_plane_contract_ID) {
        const c = await db.run(SELECT.one.from(CONTRACTS).where({ ID: order.into_plane_contract_ID }));
        if (c && live(c, on)) return shape(c, 'ORDER_CONTRACT');
    }
    if (supplierId) {
        const rows = await db.run(SELECT.from(CONTRACTS).where({ supplier_ID: supplierId }));
        const hits = rows.filter(c => live(c, on));
        if (hits.length === 1) return shape(hits[0], 'SUPPLIER_CONTRACT');
    }
    return null;
}

/**
 * The same answer for many invoices at once, for the line views - one query
 * whatever the number of lines. Keyed `supplierId|date`.
 */
async function serviceRatesBySupplier(pairs, tx) {
    const db = tx || cds.db;
    const out = new Map();
    const suppliers = [...new Set(pairs.map(p => p.supplierId).filter(Boolean))];
    if (!suppliers.length) return out;
    const rows = await db.run(SELECT.from(CONTRACTS).where({ supplier_ID: { in: suppliers } }));
    for (const p of pairs) {
        const hits = rows.filter(c => c.supplier_ID === p.supplierId && live(c, day(p.asOf)));
        out.set(`${p.supplierId}|${day(p.asOf) || ''}`,
                hits.length === 1 ? shape(hits[0], 'SUPPLIER_CONTRACT') : null);
    }
    return out;
}

module.exports = { isServiceCharge, serviceRateFor, serviceRatesBySupplier };
