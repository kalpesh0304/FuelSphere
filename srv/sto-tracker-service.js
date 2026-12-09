/**
 * FuelSphere - STO Tracker Service handlers.
 *
 * ===========================================================================
 * WHAT IS HERE AND WHAT IS IN THE LIBRARY
 * ===========================================================================
 *
 * srv/lib/sto-tracker.js holds the DERIVATION - the join, the status machine
 * and the traffic light - and is callable from anywhere, which is what lets
 * the order and ticket services re-derive a row on save and lets the harness
 * judge a hand-built row without a fixture.
 *
 * This file holds the SERVICE: the live figures a read has to compute, the
 * five actions the specification allows, and the refusals that stop an action
 * from recording something that is not true.
 *
 * ===========================================================================
 * THE REFUSALS ARE THE POINT OF THE ACTIONS
 * ===========================================================================
 *
 * Four of the five actions can be pressed on a row where they mean nothing -
 * retry a posting that was never attempted, complete a delivery whose goods
 * receipt has not posted - and each of those would write a FACT into a change
 * log that auditors read. An action that quietly does nothing is worse than
 * one that refuses: the log then says a person did something they did not.
 */
'use strict';

const cds = require('@sap/cds');
const { SELECT, UPDATE } = cds.ql;
const T = require('./lib/sto-tracker');

const TRACKER = 'fuelsphere.STO_TRACKER';
const LOG = cds.log('sto-tracker');

/** The key off a bound action's params, whatever shape they arrive in. */
function keyOf(params) {
    const last = params[params.length - 1];
    return typeof last === 'object' ? last.ID : last;
}

module.exports = class StoTrackerService extends cds.ApplicationService {
    async init() {

        const { StoTrackers, StoTrackerKpis } = this.entities;

        // ===================================================================
        // READ - the two figures that cannot be stored
        // ===================================================================
        //
        // EVERY VIRTUAL IS SET ON EVERY ROW, INCLUDING TO NULL. An unset
        // virtual is dropped from the OData response entirely, and the client
        // then logs "invalid segment" against a property its own metadata
        // promised - a bug that reads as a broken service and is a missing
        // assignment.
        //
        // THE RULE IS RESOLVED ONCE PER CARRIER, not once per row. A list
        // page of fifty rows at one station would otherwise read the rule
        // table fifty times to print the same name.
        this.after('READ', StoTrackers, async (data) => {
            const rows = (Array.isArray(data) ? data : [data]).filter(Boolean);
            if (!rows.length) return;
            const now = new Date();
            const cache = new Map();

            for (const row of rows) {
                const ages = T.liveAges(row, now);
                row.ageHours = ages.ageHours;
                row.amberHours = ages.amberHours;
                row.ruleName = null;
                row.ruleSource = null;

                const key = `${row.carrier_code || ''}|${row.flight_date || ''}`;
                try {
                    if (!cache.has(key)) {
                        cache.set(key, await T.resolveRule(cds.db, row.carrier_code,
                                                           row.flight_date));
                    }
                    const rule = cache.get(key);
                    row.ruleName = rule.rule_name || null;
                    row.ruleSource = rule.source || null;
                } catch (e) {
                    // A READ MUST NOT FAIL BECAUSE CONFIGURATION IS
                    // UNREADABLE. The list has to open; the rule name is
                    // informational beside a light that is already computed
                    // and stored.
                    LOG.warn('the threshold rule could not be resolved for a tracker read', e);
                }
            }
        });

        // ===================================================================
        // THE KPI ROW
        // ===================================================================
        //
        // COUNTED FROM THE STORED ROWS, which means these five figures are as
        // at the last derivation of each row and not as at this instant. That
        // is the same staleness the list itself carries, deliberately: a KPI
        // header that disagreed with the list beneath it would be worse than
        // one that is a few minutes old, and `as_at` is returned so a caller
        // can see which it is.
        this.on('READ', StoTrackerKpis, async () => {
            const rows = await cds.db.run(SELECT.from(TRACKER).columns(
                'traffic_light', 'is_open', 'gi_pending', 'gr_pending',
                'variance_out', 'invoice_pending'));

            // COUNTED OFF THE SAME FIVE COLUMNS THE TABS FILTER ON. Counting
            // them from the underlying conditions instead would be a second
            // definition of each bucket, and a tab headed "GR pending 14"
            // that opens onto eleven rows is a tracker nobody trusts again.
            const count = (col) => rows.filter(r => r[col] === true || r[col] === 1).length;

            return [{
                ID: 'ALL',
                total_tracked: rows.length,
                open_count: count('is_open'),
                gi_pending: count('gi_pending'),
                gr_pending: count('gr_pending'),
                variance_out: count('variance_out'),
                invoice_pending: count('invoice_pending'),
                red_count: rows.filter(r => r.traffic_light === 'RED').length,
                amber_count: rows.filter(r => r.traffic_light === 'AMBER').length,
                as_at: new Date().toISOString()
            }];
        });

        // ===================================================================
        // ACTIONS
        // ===================================================================

        /** The stored row, or a refusal naming what was asked for. */
        const load = async (req) => {
            const ID = keyOf(req.params);
            const [row] = await cds.db.run(SELECT.from(TRACKER).where({ ID }));
            if (!row) {
                req.error(404, `STO401: tracker row ${ID} no longer exists. It is derived from a `
                    + 'fuel order supplied from own bulk storage; if the order was switched to a '
                    + 'supplier the row is no longer maintained.');
                return null;
            }
            return row;
        };

        this.on('refresh', StoTrackers, async (req) => {
            const row = await load(req);
            if (!row) return;
            const r = await T.derive(cds.transaction(req), row.order_ID,
                                     { actor: req.user.id || 'UNKNOWN' });
            if (r && r.skipped) {
                return `Not re-derived: ${r.skipped}. The row is left as it was.`;
            }
            return `Re-derived: ${r.status}, ${r.traffic_light}.`
                + (r.changed ? ` ${r.changed} change(s) logged.` : ' Nothing changed.')
                + (r.notified ? ` ${r.notified} notification(s) raised.` : '');
        });

        this.on('refreshAll', async (req) => {
            const limit = Number(req.data.limit) || 0;
            if (limit < 0) {
                return req.error(400, 'STO407: the limit cannot be negative. Leave it empty to '
                    + 'refresh every tracked order.', 'limit');
            }
            const r = await T.deriveAll(cds.transaction(req), { limit });
            return `${r.derived} of ${r.considered} order(s) re-derived, `
                + `${r.notified} notification(s) raised, ${r.failed} failed. `
                + (r.failed ? 'The failures are in the application log; the sweep did not stop '
                    + 'at them, because a refresh that abandons two hundred rows for one bad '
                    + 'order is a refresh nobody can rely on.' : '');
        });

        /**
         * RETRY, WHICH REFUSES TODAY AND SAYS WHY.
         *
         * There is no STO/GI/GR integration to retry. A button that reported
         * success here would claim three documents exist; one that silently
         * did nothing would leave the user pressing it again. So it refuses,
         * and it distinguishes the two real cases: a row with a kept S/4
         * error message has something to retry once the integration lands,
         * and a row without one never attempted anything.
         */
        this.on('retryPosting', StoTrackers, async (req) => {
            const row = await load(req);
            if (!row) return;

            // ---- WARNED, NOT REFUSED, AND THE REASON IS THE AUDIT ROW ----
            //
            // THE OBVIOUS SHAPE FOR THIS ACTION IS req.error, AND IT CANNOT
            // BE USED. An error rolls the request transaction back and takes
            // the change-log row with it - so the first version wrote the
            // audit entry, refused, and left a message telling the user "the
            // attempt is recorded in the change log" while the log held
            // nothing. EXIT-10 of the tracker harness failed on exactly that
            // sentence being untrue.
            //
            // A SECOND TRANSACTION DOES NOT WORK EITHER, and this was
            // measured rather than reasoned: cds.tx() inside a request
            // handler waits for a database connection the request itself is
            // holding, and on SQLite - one connection - the whole harness
            // hung until it was killed.
            //
            // SO: req.warn, WHICH DOES NOT ROLL BACK. The audit row commits,
            // the user gets the refusal as a message in sap-messages, and the
            // returned text says plainly that nothing was retried. STO405
            // stays in the wording because that is what makes it findable.
            //
            // SOMEBODY PRESSED THE BUTTON AND THAT IS A FACT ABOUT THE WORLD,
            // not about whether the posting worked. A change log that records
            // only what succeeded cannot answer the question it exists for -
            // why nobody chased this row - and "three people retried it and
            // were refused" is the most useful entry it could hold.
            await T.appendEvent(cds.transaction(req), row.ID, {
                event_type: 'RETRY',
                actor: req.user.id || 'UNKNOWN',
                to_value: row.status,
                detail: 'A posting retry was asked for. Refused: the STO, goods issue and '
                    + 'goods receipt postings are not automated in this system.'
            });

            const why = row.error_message
                ? 'STO405: the S/4 posting cannot be retried from here, because FuelSphere does '
                  + 'not post the stock transport order chain yet. The kept message from the '
                  + `last attempt is: ${String(row.error_message).slice(0, 300)}`
                : 'STO405: there is no failed posting on this row to retry. The stock transport '
                  + 'order, the goods issue and the goods receipt are not posted by FuelSphere '
                  + 'yet - no attempt has been made, so there is nothing to repeat.';
            req.warn(why);
            return `Nothing was retried. ${why} The attempt is recorded in the change log.`;
        });

        /**
         * A REVISED STO QUANTITY.
         *
         * IT DOES NOT TOUCH THE FUEL ORDER, and that is the whole reason this
         * field exists separately: the order holds what was PLANNED and the
         * STO holds what was COMMITTED. Writing the revision back onto the
         * order would make the variance between plan and commitment vanish at
         * the moment somebody recorded it.
         *
         * NOT PUSHED TO S/4 EITHER, and the message says so. A revision
         * recorded here and not in S/4 is a note, not an instruction, and a
         * user who believes otherwise will not go and change the document.
         */
        this.on('updateStoQuantity', StoTrackers, async (req) => {
            const row = await load(req);
            if (!row) return;
            const qty = Number(req.data.quantity);
            const reason = (req.data.reason || '').trim();

            if (!(qty > 0)) {
                return req.error(400, 'STO402: the revised STO quantity must be greater than '
                    + 'zero. To cancel the transfer, withdraw the fuel order - a zero-quantity '
                    + 'stock transport order is not a cancellation, it is a document that moves '
                    + 'nothing.', 'quantity');
            }
            if (!reason) {
                return req.error(400, 'STO403: a reason is required. The change log is the only '
                    + 'record of why a committed quantity moved, and "the quantity changed" is '
                    + 'not a record.', 'reason');
            }

            const before = row.sto_quantity;
            const actual = row.actual_quantity === null ? null : Number(row.actual_quantity);
            const variance = actual === null ? null : Math.round((actual - qty) * 100) / 100;
            const variancePct = (variance !== null && qty)
                ? Math.round((variance / qty) * 100000) / 1000 : null;

            await cds.transaction(req).run(UPDATE(TRACKER).set({
                sto_quantity: qty,
                sto_quantity_source: 'REVISED',
                variance_qty: variance,
                variance_pct: variancePct
            }).where({ ID: row.ID }));

            await T.appendEvent(cds.transaction(req), row.ID, {
                event_type: 'QTY_UPDATE',
                actor: req.user.id || 'UNKNOWN',
                from_value: before, to_value: qty,
                detail: reason
            });

            // RE-DERIVED AFTERWARDS, because the light depends on the
            // variance and the variance has just moved. derive() keeps a
            // REVISED quantity rather than overwriting it with the order's.
            await T.derive(cds.transaction(req), row.order_ID,
                           { actor: req.user.id || 'UNKNOWN' });

            return `STO quantity recorded as ${qty} (was ${before}). This is recorded in `
                + 'FuelSphere only - the stock transport order in S/4 is not changed by it, and '
                + 'has to be revised there separately.';
        });

        /**
         * DELIVERY COMPLETED.
         *
         * REFUSED BEFORE THE GOODS RECEIPT, because "delivery completed" on an
         * STO means the receiving plant has taken the stock in, and nothing
         * has taken anything in until the goods receipt posts. Setting it
         * early closes the row, takes it off every open-items list, and the
         * fuel is still in transit on the books.
         */
        this.on('setDeliveryCompleted', StoTrackers, async (req) => {
            const row = await load(req);
            if (!row) return;
            const completed = req.data.completed !== false;
            const note = (req.data.note || '').trim() || null;

            if (completed && !row.gr_number) {
                return req.error(409, 'STO404: the delivery cannot be marked complete before a '
                    + 'goods receipt has posted against the stock transport order. Until it '
                    + 'does, the fuel is in transit between plants on the books - and marking '
                    + 'this complete would take the row off every open-items list while the '
                    + 'stock is still nowhere.', 'completed');
            }

            await cds.transaction(req).run(UPDATE(TRACKER).set({
                delivery_completed: completed,
                delivery_completed_at: completed ? new Date().toISOString() : null,
                delivery_completed_by: completed ? (req.user.id || 'UNKNOWN') : null
            }).where({ ID: row.ID }));

            await T.appendEvent(cds.transaction(req), row.ID, {
                event_type: 'DELIVERY',
                actor: req.user.id || 'UNKNOWN',
                from_value: row.delivery_completed === true, to_value: completed,
                detail: note
            });

            await T.derive(cds.transaction(req), row.order_ID,
                           { actor: req.user.id || 'UNKNOWN' });
            return completed
                ? 'Delivery marked complete. The row closes once no accrual is outstanding.'
                : 'The delivery-complete mark has been taken off; the row reopens.';
        });

        /**
         * RAISE A NOTIFICATION BY HAND.
         *
         * LOGGED, NOT SENT, exactly as an automatic one is - there is no mail
         * destination, no Work Zone channel and no Event Mesh binding in this
         * system. The returned message says so, because a person who presses
         * Notify and is told "notified" will stop chasing.
         */
        this.on('notify', StoTrackers, async (req) => {
            const row = await load(req);
            if (!row) return;
            const note = (req.data.note || '').trim() || null;
            const tx = cds.transaction(req);

            // FORCED, so it does not depend on a transition: the point of the
            // button is to raise one for a row whose trigger has already
            // fired and been notified.
            const logged = await T.evaluateNotifications(tx,
                { ...row, status: row.status, traffic_light: row.traffic_light },
                null, { now: new Date() });

            await T.appendEvent(tx, row.ID, {
                event_type: 'NOTIFIED',
                actor: req.user.id || 'UNKNOWN',
                to_value: 'MANUAL',
                detail: note || 'Raised by hand from the object page.'
            });

            if (!logged) {
                return 'No notification rule matches this row, so nothing was logged. Check the '
                    + 'rules under Notification Settings - a rule scoped to another station will '
                    + 'not fire here.';
            }
            return `${logged} notification(s) logged against this STO. NOTHING WAS DELIVERED: `
                + 'this system has no mail, Work Zone or Event Mesh channel configured, and each '
                + 'logged row says so on its face.';
        });

        /**
         * THE S/4 LINKS.
         *
         * THE HOST IS CONFIGURATION, NEVER A GUESS. An S/4 launchpad URL
         * built from a hard-coded host opens somebody else's system or a
         * browser error, so this reads FS_S4_UI_BASE and refuses without it.
         */
        this.on('openInS4', StoTrackers, async (req) => {
            const row = await load(req);
            if (!row) return;
            const base = (process.env.FS_S4_UI_BASE || '').replace(/\/+$/, '');
            if (!base) {
                return req.error(409, 'STO406: no S/4 launchpad address is configured, so no '
                    + 'link can be built. Set FS_S4_UI_BASE to the S/4 Fiori launchpad host. '
                    + 'The document numbers on this page are what ME23N, MB03 and FB03 need: '
                    + `STO ${row.sto_number || '(none)'}, goods issue `
                    + `${row.gi_number || '(none)'}, goods receipt ${row.gr_number || '(none)'}.`);
            }
            const links = [];
            if (row.sto_number) {
                links.push(`STO: ${base}/ui#PurchaseOrder-display`
                    + `?PurchaseOrder=${row.sto_number}`);
            }
            if (row.gi_number) {
                links.push(`Goods issue: ${base}/ui#MaterialDocument-display`
                    + `?MaterialDocument=${row.gi_number}&MaterialDocumentYear=${row.gi_year || ''}`);
            }
            if (row.gr_number) {
                links.push(`Goods receipt: ${base}/ui#MaterialDocument-display`
                    + `?MaterialDocument=${row.gr_number}&MaterialDocumentYear=${row.gr_year || ''}`);
            }
            if (row.gr_accounting_doc) {
                links.push(`Accounting document: ${base}/ui#AccountingDocument-display`
                    + `?AccountingDocument=${row.gr_accounting_doc}`);
            }
            if (!links.length) {
                return 'This STO has no S/4 documents yet, so there is nothing to open. The '
                    + 'stock transport order is raised by the S/4 integration, which is not in '
                    + 'place.';
            }
            return links.join('\n');
        });

        await super.init();
    }
};
