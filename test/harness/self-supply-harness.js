/**
 * SELF-SUPPLY: THE AIRLINE'S OWN FUEL, FROM ITS OWN BULK STORAGE
 * ==============================================================
 *
 * Asked for on 9 Dec 2026, across five apps: a Self option on the two
 * supplier mapping apps, the arrangement shown on the flight page's two
 * determination tabs, a fuel supply source on the order with its stock
 * transport order, and the STO/GI numbers on the fuel ticket.
 *
 * WHAT THIS HARNESS IS GUARDING, and it is not the screens.
 *
 * The dangerous half of this change is that `supplier`, `contract` and
 * `contract_line_item` LOST @mandatory. That annotation was doing real work on
 * every row that is not self-supplied, and CAP runs input validation BEFORE
 * any handler - so it could not simply stay, because a self-supplied row would
 * be refused by the framework for a missing supplier that the tick is the
 * whole reason for, with no handler reached to explain it.
 *
 * The requirement therefore moved into srv/mapping-service.js as CAR412 and
 * CAR414. A requirement that moves from the schema into a handler is a
 * requirement that can be silently LOST - delete the handler and the model
 * still compiles, every app still runs, and rows with no supplier start
 * saving. EXIT-2 and EXIT-3 are what notice.
 *
 * EXIT-9 guards the other expensive failure: a ticket drawn from the airline's
 * own tank raising a VENDOR PURCHASE ORDER against a supplier who never sold
 * anything. That is not cosmetic - it commits against a contract and creates a
 * liability to pay.
 */
process.env.CDS_REQUIRES_DB_KIND = 'sqlite';
process.env.CDS_REQUIRES_DB_CREDENTIALS_URL = ':memory:';

const PROJECT = require('node:path').resolve(__dirname, '..', '..');
const cds = require(`${PROJECT}/node_modules/@sap/cds`);
const assert = require('node:assert');

const test = cds.test(PROJECT);
const out = (s) => process.stdout.write('      ' + s + '\n');
const db = () => cds.connect.to('db');

const MAP = '/odata/v4/mappings';
const TICKETS = '/odata/v4/tickets';
const ORDERS = '/odata/v4/orders';

async function call(fn) {
    try { const r = await fn(); return { status: r.status, body: r.data }; }
    catch (e) {
        return { status: e.response?.status ?? 'ERR', body: e.response?.data,
                 msg: e.response?.data?.error?.message ?? e.message };
    }
}

/** Draft create then activate - the only way a draft-enabled entity is written. */
async function save(entity, data) {
    const draft = await call(() => test.POST(`${MAP}/${entity}`, data));
    if (!draft.body?.ID) return draft;
    const key = `ID=${draft.body.ID},IsActiveEntity=false`;
    return call(() => test.POST(`${MAP}/${entity}(${key})/draftActivate`, {}));
}

describe('Self-supply from the airline own bulk storage', () => {

    let BOS, supplier, contractLine, carrier;

    before(async () => {
        const d = await db();
        [BOS] = await d.run(cds.ql.SELECT.from('fuelsphere.MASTER_AIRPORTS')
            .where({ iata_code: 'BOS' }));

        // BORROW THE KEYS FROM A ROW THAT ALREADY SAVES. Whatever a live
        // mapping carries is known to satisfy CAR401 and the rest, so a
        // refusal in this harness is about self-supply and nothing else.
        const [live] = await d.run(cds.ql.SELECT.from('fuelsphere.STATION_SUPPLIER_MAP')
            .where({ is_active: true }));
        assert.ok(live, 'no station mapping to borrow keys from');
        carrier = live.carrier_carrier_code;
        supplier = { ID: live.supplier_ID };
        contractLine = { ID: live.contract_ID, item: live.contract_line_item };

        // Same reasoning as mapping-tables-harness: the migration seeded rows
        // that collide with the ones these criteria create, and CAR402
        // correctly refuses the collision. Only the migrated rows go.
        const migrated = { created_by: 'MIGRATION_DESIGNATIONS' };
        await d.run(cds.ql.DELETE.from('fuelsphere.STATION_SUPPLIER_MAP').where(migrated));
        await d.run(cds.ql.DELETE.from('fuelsphere.FLIGHT_SUPPLIER_MAP').where(migrated));
        out(`borrowed carrier ${carrier}; BOS is ${BOS?.iata_code}`);
    });

    // is_default IS NOT IN HERE, deliberately. EXIT-8 needs a DEFAULT station
    // row to reach the Station Level tab, but putting is_default in the shared
    // base made CAR413 - one default vendor per fuel type per station - fire
    // first on EXIT-2, EXIT-3 and EXIT-4, so those three stopped testing the
    // codes they are named after. Only EXIT-1's row asks to be the default.
    const base = () => ({
        airport_ID: BOS.ID,
        carrier_carrier_code: carrier,
        valid_from: '2026-12-09',
        valid_to: '2026-12-31',
        is_active: true
    });

    // ------------------------------------------------------------- EXIT-1 --
    //
    // THE ROW @mandatory MADE IMPOSSIBLE. Before today this save could not
    // succeed under any values: the schema demanded a supplier, a contract and
    // a contract line, and self-supply has none of the three.
    it('EXIT-1  a self-supplied station mapping saves with no supplier or contract', async () => {
        // is_default SO EXIT-8 CAN REACH IT. The station arm of
        // DESIGNATION_FROM_MAPS selects the station's default row only, so a
        // self-supplied mapping that is not the default never appears on the
        // Station Level determination tab.
        const r = await save('StationSupplierMappings',
            { ...base(), self_supplied: true, is_default: true });
        out(`self-supplied station mapping: ${r.status} ${r.msg ?? ''}`);
        assert.strictEqual(r.status, 201, 'a self-supplied mapping was refused');

        const d = await db();
        const [row] = await d.run(cds.ql.SELECT.from('fuelsphere.STATION_SUPPLIER_MAP')
            .where({ ID: r.body.ID }));
        assert.strictEqual(row.supplier_ID, null, 'a self-supplied row kept a supplier');
        assert.strictEqual(row.contract_ID, null, 'a self-supplied row kept a contract');
        out('supplier, contract and line all empty, as they should be');
    });

    // ------------------------------------------------------------- EXIT-2 --
    //
    // THE HALF OF @mandatory THAT STILL HOLDS. This is the criterion that
    // notices if CAR412 is ever deleted: the model would still compile and
    // every app would still run, while rows with no supplier quietly saved.
    it('EXIT-2  a mapping with no supplier and no self-supply is refused (CAR412)', async () => {
        const r = await save('StationSupplierMappings', { ...base(), self_supplied: false });
        out(`${r.status}: ${(r.msg ?? '').slice(0, 110)}`);
        assert.notStrictEqual(r.status, 201, 'a mapping with no supplier at all was accepted');
        assert.match(r.msg ?? '', /CAR412/);
    });

    // ------------------------------------------------------------- EXIT-3 --
    it('EXIT-3  a supplier with no contract line is refused (CAR414)', async () => {
        const r = await save('StationSupplierMappings',
            { ...base(), supplier_ID: supplier.ID });
        out(`${r.status}: ${(r.msg ?? '').slice(0, 110)}`);
        assert.notStrictEqual(r.status, 201, 'fuel bought with no contract line was accepted');
        assert.match(r.msg ?? '', /CAR414/);
    });

    // ------------------------------------------------------------- EXIT-4 --
    //
    // THE CONVERSE, and not symmetry for its own sake: a self-supplied row
    // carrying a vendor is TWO ANSWERS to "what does S/4 post" - the flag
    // routes it to a stock transport order while the contract says buy it.
    it('EXIT-4  self-supplied while naming a supplier is refused (CAR415)', async () => {
        const r = await save('StationSupplierMappings',
            { ...base(), self_supplied: true, supplier_ID: supplier.ID });
        out(`${r.status}: ${(r.msg ?? '').slice(0, 130)}`);
        assert.notStrictEqual(r.status, 201, 'a self-supplied row kept a vendor');
        assert.match(r.msg ?? '', /CAR415/);
    });

    // ------------------------------------------------------------- EXIT-5 --
    //
    // THE ANSWER TO "HOW DO WE SHOW SELF". Two derived columns rather than the
    // word Self written into the supplier name: the mode is filterable and the
    // name is what a reader sees where the supplier column is legitimately
    // empty. Both are calculated on read, so neither can contradict the flag.
    it('EXIT-5  the derived columns resolve SELF and carry a readable name', async () => {
        const d = await db();
        const rows = await d.run(cds.ql.SELECT.from('fuelsphere.STATION_SUPPLIER_MAP')
            .columns('self_supplied', 'fuel_supply_mode', 'fuel_supplier_name', 'supplier_ID')
            .where({ self_supplied: true }));
        assert.ok(rows.length, 'no self-supplied row to read back');
        for (const r of rows) {
            assert.strictEqual(r.fuel_supply_mode, 'SELF');
            assert.match(r.fuel_supplier_name, /Own - Fuel Farm/);   // the business wording, 10 Dec 2026
        }
        out(`${rows.length} self-supplied row(s), all reading `
            + `${rows[0].fuel_supply_mode} / "${rows[0].fuel_supplier_name}"`);

        // AND THE SUPPLIER PATH STILL READS SUPPLIER - the else arm matters
        // just as much, because every pre-existing row takes it.
        const normal = await d.run(cds.ql.SELECT.from('fuelsphere.STATION_SUPPLIER_MAP')
            .columns('fuel_supply_mode', 'fuel_supplier_name')
            .where({ self_supplied: false, supplier_ID: { '!=': null } }));
        if (normal.length) {
            assert.strictEqual(normal[0].fuel_supply_mode, 'SUPPLIER');
            out(`and a bought-fuel row reads ${normal[0].fuel_supply_mode} / `
                + `"${normal[0].fuel_supplier_name}"`);
        }
    });

    // ------------------------------------------------------------- EXIT-6 --
    //
    // WHAT THE SCREEN ACTUALLY DISABLES. 1 is ReadOnly and 7 is Mandatory, so
    // the supplier path KEEPS the requirement it has always had and only
    // self-supply relaxes it. A virtual element left unset would be dropped
    // from the response and the client would log "invalid segment".
    it('EXIT-6  purchaseFieldControl closes the purchase side only when self-supplied', async () => {
        // BOTH BRANCHES ARE FETCHED EXPLICITLY. Reading one unfiltered page
        // and checking whatever it contains is how this criterion first
        // passed WITHOUT EVER EXERCISING THE ReadOnly BRANCH: the page held 50
        // bought-fuel rows and none of the self-supplied one, so the only
        // value the change introduced went unmeasured.
        const selfRows = await call(() => test.GET(`${MAP}/StationSupplierMappings`
            + '?$filter=self_supplied eq true&$select=self_supplied,purchaseFieldControl'));
        const boughtRows = await call(() => test.GET(`${MAP}/StationSupplierMappings`
            + '?$filter=self_supplied eq false&$select=self_supplied,purchaseFieldControl&$top=50'));
        assert.strictEqual(selfRows.status, 200);
        assert.strictEqual(boughtRows.status, 200);
        assert.ok(selfRows.body.value.length, 'no self-supplied row to check the control on');
        assert.ok(boughtRows.body.value.length, 'no bought-fuel row to check the control on');

        for (const row of [...selfRows.body.value, ...boughtRows.body.value]) {
            assert.notStrictEqual(row.purchaseFieldControl, undefined,
                'the field control was dropped from the response');
            assert.strictEqual(row.purchaseFieldControl, row.self_supplied === true ? 1 : 7);
        }
        out(`${selfRows.body.value.length} self-supplied row(s) -> ReadOnly(1), `
            + `${boughtRows.body.value.length} bought-fuel row(s) -> Mandatory(7)`);
    });

    // ------------------------------------------------------------- EXIT-7 --
    //
    // THE FLIGHT MAP TOO, where self-supply closes the supplier alone - a
    // flight row overrides who fuels, not what the fuel is bought on, so it
    // has no contract columns. CAR410 (the station must already have this
    // supplier) must not fire on a row that names no supplier at all.
    it('EXIT-7  a self-supplied flight mapping saves and CAR410 does not block it', async () => {
        const r = await save('FlightSupplierMappings', {
            flight_number: 'ZZ901',
            airport_ID: BOS.ID,
            carrier_carrier_code: carrier,
            valid_from: '2026-12-09',
            self_supplied: true,
            is_active: true
        });
        out(`self-supplied flight mapping: ${r.status} ${(r.msg ?? '').slice(0, 110)}`);
        assert.strictEqual(r.status, 201, 'a self-supplied flight mapping was refused');
        assert.doesNotMatch(r.msg ?? '', /CAR410/);
    });

    // ------------------------------------------------------------- EXIT-8 --
    //
    // THE TWO TABS ON THE FLIGHT PAGE read this view through the designation
    // and station_default associations. If the columns are not projected
    // through all four of its union arms, the tabs show nothing and the
    // annotation silently renders an empty cell.
    it('EXIT-8  the flight page determination view carries the self-supply columns', async () => {
        const d = await db();
        const rows = await d.run(cds.ql.SELECT.from('fuelsphere.DESIGNATION_FROM_MAPS')
            .columns('station_code', 'flight_number', 'designation_type', 'fuel_supply_mode',
                     'fuel_supplier_name', 'into_plane_mode')
            .where({ fuel_supply_mode: 'SELF' }));
        assert.ok(rows.length, 'the determination view resolved no self-supplied row');
        for (const r of rows) assert.match(r.fuel_supplier_name, /Own - Fuel Farm/);
        out(`${rows.length} determination row(s) resolving as SELF`);

        // BOTH ARMS, NOT JUST ONE, and asserted rather than printed. The view
        // is a union of a flight arm and a station arm; the Flight Level tab
        // reads one and the Station Level tab the other, so a column projected
        // through only one arm leaves the other tab blank with no error.
        //
        // flight_number IS WHAT TELLS THEM APART, not designation_type - all
        // four arms of the union label themselves 'PRIMARY', so grouping on
        // the type reports one arm however many are really there, which is
        // what this criterion did on its first run.
        const flightArm = rows.filter(r => r.flight_number);
        const stationArm = rows.filter(r => !r.flight_number);
        out(`flight arm: ${flightArm.length} row(s), station arm: ${stationArm.length} row(s)`);
        assert.ok(flightArm.length, 'nothing reached the Flight Level tab');
        assert.ok(stationArm.length, 'nothing reached the Station Level tab');
    });

    // ------------------------------------------------------------- EXIT-9 --
    //
    // THE EXPENSIVE ONE. register() hooked after CREATE on every ticket with
    // no regard for where the fuel came from, so a ticket drawn out of the
    // airline's own tank raised a vendor purchase order and a vendor goods
    // receipt against a supplier who never sold anything.
    it('EXIT-9  a temp-storage ticket is refused the vendor purchase-order path', async () => {
        const d = await db();
        const ID = cds.utils.uuid();
        await d.run(cds.ql.INSERT.into('fuelsphere.FUEL_TICKETS').entries({
            ID,
            ticket_number: 'SELF-SUPPLY-GUARD-1',
            uplift_source: 'STORAGE',
            quantity: 1000,
            uom_code: 'LTR'
        }));

        const r = await call(() => test.POST(
            `${TICKETS}/FuelTickets(ID=${ID},IsActiveEntity=true)/TicketService.postToS4`, {}));
        out(`postToS4 on a temp-storage ticket: ${r.status} ${(r.msg ?? '').slice(0, 130)}`);
        assert.notStrictEqual(r.status, 200, 'a storage uplift was sent down the purchase path');
        // THE TEMP ARM'S OWN SENTENCE. This read /own bulk storage|stock
        // transport/ while one code carried both meanings, and that is the
        // half of the message that moved to BULK on 9 Dec - see EXIT-15,
        // which asserts the two arms do not share a wording.
        assert.match(r.msg ?? '', /temp storage location/i);

        // AND NOTHING WAS POSTED. The s4_* fields must stay empty rather than
        // carry a status that implies a document exists.
        const [after] = await d.run(cds.ql.SELECT.from('fuelsphere.FUEL_TICKETS')
            .columns('s4_po_number', 's4_gr_number', 's4_posting_status').where({ ID }));
        assert.strictEqual(after.s4_po_number, null, 'a purchase order was raised anyway');
        out('no purchase order, no goods receipt, no invented posting status');
    });

    // ------------------------------------------------------------ EXIT-10 --
    //
    // THE ORDER SIDE. "If it is selected as self then keep the supplier
    // related fields in station and supplier section blank or NA."
    //
    // THE FIELD CONTROL ALONE DOES NOT DO THIS, and that is the point of this
    // criterion. Closing the two fields stops somebody TYPING a supplier; it
    // does not remove one already there. An order raised against a vendor and
    // later switched to Self would keep the vendor and show it on the card,
    // reading as an order that is both bought and self-supplied.
    it('EXIT-10 switching an order to self-supply clears the vendor it was raised against', async () => {
        const d = await db();
        const draft = await call(() => test.POST(`${ORDERS}/FuelOrders`, {
            station_code: 'BOS',
            ordered_quantity: 5000,
            requested_date: '2026-12-15',
            supplier_ID: supplier.ID,
            fuel_supply_source: 'BULK'
        }));
        assert.ok(draft.body?.ID, `the order draft was refused: ${draft.msg ?? draft.status}`);
        const r = await call(() => test.POST(
            `${ORDERS}/FuelOrders(ID=${draft.body.ID},IsActiveEntity=false)/draftActivate`, {}));
        out(`self-supplied order: ${r.status} ${(r.msg ?? '').slice(0, 110)}`);
        assert.strictEqual(r.status, 201);

        const [row] = await d.run(cds.ql.SELECT.from('fuelsphere.FUEL_ORDERS')
            .columns('fuel_supply_source', 'supplier_ID', 'contract_ID')
            .where({ ID: draft.body.ID }));
        assert.strictEqual(row.fuel_supply_source, 'BULK');
        assert.strictEqual(row.supplier_ID, null,
            'a self-supplied order kept the vendor it was raised against');
        out('supplier and contract cleared, so the Station & Supplier card reads blank');
    });

    // ------------------------------------------------------------ EXIT-11 --
    //
    // AND THE CONTROL THAT CLOSES THEM. Declared, filled on every read and
    // named in the side effect - none of which closes a field, because the
    // field has to point AT the control. It did not, until this criterion
    // went looking for the value the screen would actually read.
    it('EXIT-11 the order closes supplier and contract only when self-supplied', async () => {
        // BOTH BRANCHES FETCHED EXPLICITLY, for the reason EXIT-6 records: an
        // unfiltered page held 50 supplier-path orders and none of the
        // self-supplied one, so the only value this change introduced went
        // unmeasured while the criterion passed.
        const selfOrders = await call(() => test.GET(`${ORDERS}/FuelOrders`
            + "?$filter=fuel_supply_source eq 'BULK' or fuel_supply_source eq 'STORAGE'"
            + '&$select=fuel_supply_source,supplyFieldControl'));
        const boughtOrders = await call(() => test.GET(`${ORDERS}/FuelOrders`
            + "?$filter=fuel_supply_source eq 'SUPPLIER'"
            + '&$select=fuel_supply_source,supplyFieldControl&$top=50'));
        assert.strictEqual(selfOrders.status, 200);
        assert.strictEqual(boughtOrders.status, 200);
        assert.ok(selfOrders.body.value.length,
            'no self-supplied order, so the ReadOnly branch would go unmeasured');
        assert.ok(boughtOrders.body.value.length, 'no supplier-path order to compare against');

        for (const row of [...selfOrders.body.value, ...boughtOrders.body.value]) {
            assert.notStrictEqual(row.supplyFieldControl, undefined,
                'the field control was dropped from the response');
            // EVERY NON-PURCHASE SOURCE, NOT ONE NAMED CODE. Written as
            // `=== 'STORAGE'` this assertion agreed with the handler it was
            // checking by sharing its mistake - both would have had to be
            // wrong in the same way for a BULK order to stay editable, and
            // on 9 Dec both were.
            assert.strictEqual(row.supplyFieldControl,
                row.fuel_supply_source === 'SUPPLIER' ? 3 : 1);
        }
        out(`${selfOrders.body.value.length} self-supplied order(s) -> ReadOnly(1), `
            + `${boughtOrders.body.value.length} supplier-path order(s) -> Optional(3)`);
    });

    // =====================================================================
    // THREE FUEL SOURCES, NOT TWO - 9 Dec 2026
    // =====================================================================
    //
    // 'STORAGE' had meant ONE thing since October: a TEMP tank holding fuel
    // off another aircraft, already owned and already valued, going back on a
    // wing with no S/4 document at all. Relabelling it "Self - own bulk
    // storage" earlier today put a second meaning on one code, and the two
    // post DIFFERENTLY - the temp tank in the valuation ledger, the bulk farm
    // on a stock transport order. The codes were split instead.
    //
    // WHAT THE FIVE BELOW GUARD is the thing that nearly happened twice: a
    // guard written as `=== 'STORAGE'` reads FALSE for a bulk uplift and
    // sends it down the vendor purchase path - the identical hole EXIT-9
    // closed, re-opened by adding a value to an enum.

    // ------------------------------------------------------------ EXIT-12 --
    it('EXIT-12 the fuel source list offers exactly the three the business asked for', async () => {
        const r = await call(() => test.GET(`${TICKETS}/UpliftSources?$orderby=sort`));
        assert.strictEqual(r.status, 200);
        const rows = r.body.value.map(x => `${x.code}=${x.name}`);
        out(rows.join('  |  '));
        assert.deepStrictEqual(rows, [
            'SUPPLIER=Supplier',
            'BULK=Own - Fuel Farm',      // renamed by the business, 10 Dec 2026
            'STORAGE=Temp storage location'
        ], 'the dropdown is not the three options that were asked for');
    });

    // ------------------------------------------------------------ EXIT-13 --
    //
    // TKT446. THE SOURCE AND THE TANK HAVE TO AGREE, and a mismatch is not a
    // preference: one half of the posting would be wrong, silently, in the
    // books rather than on the screen. A bulk uplift out of a temp tank would
    // raise a stock transport order against stock S/4 has already expensed.
    it('EXIT-13 a bulk uplift is refused a temp tank (TKT446)', async () => {
        const r = await call(() => test.POST(`${TICKETS}/FuelTickets`, {
            ticket_number: 'THREE-SOURCE-446',
            uplift_source: 'BULK',
            storage_location_code: 'MNL-TEMP',
            quantity: 1000,
            uom_code: 'LTR'
        }));
        out(`bulk source + temp tank: ${r.status} ${(r.msg ?? '').slice(0, 150)}`);
        assert.notStrictEqual(r.status, 201, 'a bulk uplift was accepted out of a temp tank');
        assert.match(r.msg ?? '', /TKT446/);
        assert.match(r.msg ?? '', /MNL-TEMP/, 'the refusal did not name the tank');
    });

    // ------------------------------------------------------------ EXIT-14 --
    //
    // TKT447, THE OTHER DIRECTION. A temp-tank re-uplift out of the bulk farm
    // would draw a FuelSphere valuation layer down for fuel that is plant
    // stock in S/4 - counted out twice, once in each system.
    it('EXIT-14 a temp-storage uplift is refused the bulk tank farm (TKT447)', async () => {
        const r = await call(() => test.POST(`${TICKETS}/FuelTickets`, {
            ticket_number: 'THREE-SOURCE-447',
            uplift_source: 'STORAGE',
            storage_location_code: 'MNL-BULK',
            quantity: 1000,
            uom_code: 'LTR'
        }));
        out(`temp source + bulk farm: ${r.status} ${(r.msg ?? '').slice(0, 150)}`);
        assert.notStrictEqual(r.status, 201, 'a temp re-uplift was accepted out of the bulk farm');
        assert.match(r.msg ?? '', /TKT447/);
    });

    // ------------------------------------------------------------ EXIT-15 --
    //
    // THE HOLE THE SPLIT COULD HAVE RE-OPENED, measured on the new code.
    // EXIT-9 proves it for STORAGE; this proves it for BULK, which every
    // `=== 'STORAGE'` guard in the codebase read as a purchase.
    //
    // AND THE TWO MESSAGES MUST DIFFER. A temp re-uplift is FINISHED when the
    // ticket saves - the ledger moved, nothing is outstanding - while a bulk
    // uplift is WAITING for three documents nothing posts yet. One message
    // covering both would have to be vague enough that the reader cannot tell
    // which of those two they are looking at.
    it('EXIT-15 a bulk uplift is refused the vendor purchase path, with its own reason', async () => {
        const d = await db();
        const mk = async (source, number) => {
            const ID = cds.utils.uuid();
            await d.run(cds.ql.INSERT.into('fuelsphere.FUEL_TICKETS').entries({
                ID, ticket_number: number, uplift_source: source,
                quantity: 1000, uom_code: 'LTR'
            }));
            const r = await call(() => test.POST(
                `${TICKETS}/FuelTickets(ID=${ID},IsActiveEntity=true)/TicketService.postToS4`, {}));
            const [after] = await d.run(cds.ql.SELECT.from('fuelsphere.FUEL_TICKETS')
                .columns('s4_po_number', 's4_gr_number').where({ ID }));
            return { r, after };
        };

        const bulk = await mk('BULK', 'THREE-SOURCE-BULK-PO');
        out(`postToS4 on a bulk ticket: ${bulk.r.status} ${(bulk.r.msg ?? '').slice(0, 120)}`);
        assert.notStrictEqual(bulk.r.status, 200, 'a bulk uplift was sent down the purchase path');
        assert.strictEqual(bulk.after.s4_po_number, null, 'a purchase order was raised anyway');
        assert.match(bulk.r.msg ?? '', /stock transport/i);

        const temp = await mk('STORAGE', 'THREE-SOURCE-TEMP-PO');
        out(`postToS4 on a temp ticket: ${temp.r.status} ${(temp.r.msg ?? '').slice(0, 120)}`);
        assert.notStrictEqual(temp.r.status, 200);
        assert.strictEqual(temp.after.s4_po_number, null);
        assert.match(temp.r.msg ?? '', /temp storage/i);

        assert.notStrictEqual(bulk.r.msg, temp.r.msg,
            'both sources are refused with the same sentence, so the reader cannot tell '
            + 'a finished posting from a missing one');
    });

    // ------------------------------------------------------------ EXIT-16 --
    //
    // THE DOUBLE COUNT. postStorageUplift draws a FuelSphere valuation layer
    // down, and bulk stock has no layers: it is plant stock in S/4 and the
    // goods issue is what moves it. If that draw-down ever widens from
    // isTempStorage to isOwnStock, the same fuel leaves two systems once each
    // and nothing reconciles.
    //
    // THE SAVE SUCCEEDING IS THE MEASUREMENT. Had the draw-down run, the bulk
    // farm holds no valued stock and TKT445 would have refused the ticket -
    // so a green here is the ledger having been left alone.
    it('EXIT-16 a bulk uplift does not draw the valuation ledger down', async () => {
        const d = await db();
        const draft = await call(() => test.POST(`${TICKETS}/FuelTickets`, {
            ticket_number: 'THREE-SOURCE-NO-LEDGER',
            uplift_source: 'BULK',
            storage_location_code: 'MNL-BULK',
            aircraft_reg: 'RP-C7777',
            quantity: 1000,
            uom_code: 'LTR',
            // THE TWO THE SCREEN ALWAYS SENDS. Without them draftActivate
            // answers "Value is required" from CAP's own @mandatory check,
            // which looks exactly like a refusal from the new guard and is
            // not one - the first run of this criterion read that 400 as a
            // failure of the thing being tested.
            carrier_code: 'B6',
            delivery_timestamp: '2026-12-31T12:00:00Z'
        }));
        assert.ok(draft.body?.ID, `the bulk ticket draft was refused: ${draft.msg ?? draft.status}`);
        const r = await call(() => test.POST(
            `${TICKETS}/FuelTickets(ID=${draft.body.ID},IsActiveEntity=false)/draftActivate`, {}));
        out(`bulk ticket out of MNL-BULK: ${r.status} ${(r.msg ?? '').slice(0, 130)}`);
        assert.strictEqual(r.status, 201,
            'the bulk uplift was refused - the valuation draw-down ran on plant stock');

        const moves = await d.run(cds.ql.SELECT.from('fuelsphere.FUEL_STOCK_MOVEMENT_LEDGER')
            .where({ storage_location: 'MNL-BULK' }));
        assert.strictEqual(moves.length, 0,
            `${moves.length} valuation movement(s) were written against the bulk tank farm`);
        out('no valuation movement against the tank farm - the goods issue owns that move');
    });
});
