/**
 * fuel-source.js - WHERE THE FUEL CAME FROM, asked once.
 *
 * ===========================================================================
 * WHY THIS FILE EXISTS
 * ===========================================================================
 *
 * On 9 Dec 2026 a hole was closed: srv/lib/s4-fuel-posting.js hooked every
 * saved ticket with no regard for where the fuel came from, so an uplift
 * drawn out of the airline's own tank raised a VENDOR PURCHASE ORDER and a
 * vendor goods receipt against a supplier who had sold nothing - a commitment
 * against a contract and a liability to pay.
 *
 * It was closed with `uplift_source === 'STORAGE'`.
 *
 * Hours later a THIRD source arrived: bulk storage, beside the temp storage
 * that 'STORAGE' had always meant. Every one of those code comparisons would
 * have read false for it and sent it straight back down the purchase path -
 * the same hole, re-opened the same day, and invisible, because the guard
 * sitting above it still read as though it were doing its job.
 *
 * The comparisons were never asking which code was stored. They were asking
 * IS THIS A PURCHASE, and a boolean question deserves one place to live, so
 * that the next source added is a row in an enum and not a search for every
 * site that spelled the question out.
 *
 * ===========================================================================
 * THE THREE SOURCES, AND THE THREE DIFFERENT POSTINGS
 * ===========================================================================
 *
 *   SUPPLIER  bought at the wing. Purchase order, goods receipt against the
 *             vendor, supplier invoice. The only arm that is a purchase.
 *
 *   BULK      the airline's own stock at a tank farm. Nothing is bought - the
 *             stock changes PLANT, not owner - so it moves on a stock
 *             transport order, a goods issue (mvt 351) out of the supplying
 *             plant, and a goods receipt (mvt 101) as expense into the
 *             aircraft.
 *
 *   STORAGE   a TEMP tank: fuel that came off another aircraft, already
 *             bought and already valued weeks ago, going back on a wing.
 *             NO S/4 DOCUMENT AT ALL. The valuation ledger draws the tank
 *             down and that is the whole posting.
 *
 * BULK AND STORAGE ARE BOTH "OURS" AND THEY ARE NOT INTERCHANGEABLE. Treating
 * them as one would double-count: a bulk uplift that also drew a FuelSphere
 * valuation layer down would count the same fuel out twice, once in each
 * system, and a temp re-uplift that raised a stock transport order would
 * invent an S/4 document for fuel S/4 has already expensed. So this file
 * answers THREE questions, not one, and callers pick the one they mean.
 *
 * NULL IS A PURCHASE, and deliberately. Both columns default to 'SUPPLIER';
 * a row read back without the column selected, or written before the column
 * existed, is a supplier uplift. Treating an unknown as own stock would skip
 * the posting that every historic ticket needs.
 */
'use strict';

/** The stored codes. db/defuel.cds, type UpliftSource, is the contract. */
const SUPPLIER     = 'SUPPLIER';
const BULK_STORAGE = 'BULK';
const TEMP_STORAGE = 'STORAGE';

/** The matching STORAGE_LOCATION.location_type for each storage source. */
const LOCATION_TYPE = {
    [BULK_STORAGE]: 'BULK',
    [TEMP_STORAGE]: 'TEMP'
};

/** What the screens call them. Mirrors db/data/fuelsphere-UPLIFT_SOURCE_CODE.csv. */
const LABEL = {
    [SUPPLIER]:     'Supplier',
    [BULK_STORAGE]: 'Own - Fuel Farm',   // renamed by the business 10 Dec 2026; the code stays BULK
    [TEMP_STORAGE]: 'Temp storage location'
};

/** Bought from a vendor: purchase order, vendor goods receipt, invoice. */
function isPurchase(source) {
    return !source || source === SUPPLIER;
}

/** The airline's own fuel, by either route. No vendor, so no purchase order. */
function isOwnStock(source) {
    return !isPurchase(source);
}

/** Own bulk stock: needs an STO, a goods issue and a goods receipt. */
function needsStockTransport(source) {
    return source === BULK_STORAGE;
}

/** A temp tank: already valued, drawn down in the valuation ledger, no S/4. */
function isTempStorage(source) {
    return source === TEMP_STORAGE;
}

/**
 * The STORAGE_LOCATION.location_type this source must be drawn from, or null
 * for a purchase, which is drawn from no tank at all.
 */
function requiredLocationType(source) {
    return LOCATION_TYPE[source] || null;
}

/**
 * For a message. Falls back to the stored code rather than to a guess: an
 * unrecognised code in a sentence is a bug report, and 'Supplier' in its
 * place would be a quiet lie about what the row says.
 */
function label(source) {
    return LABEL[source] || String(source == null ? SUPPLIER : source);
}

module.exports = {
    SUPPLIER, BULK_STORAGE, TEMP_STORAGE,
    isPurchase, isOwnStock, needsStockTransport, isTempStorage,
    requiredLocationType, label
};
