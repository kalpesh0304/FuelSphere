#!/usr/bin/env node
/**
 * FuelSphere - seed the STO tracker BY RUNNING THE DERIVATION, not by writing it.
 *
 * The tracker holds no data of its own: every row is derived from a fuel order
 * supplied from own bulk storage, by srv/lib/sto-tracker.js, when that order or
 * its ticket is saved. Seeded orders are never "saved", so without this the
 * list stays empty until somebody presses Refresh all - and a hand-written row
 * would be an assertion about what the derivation WOULD decide, wrong the day a
 * threshold moves. Same principle as tools/seed-idr-rule-status.js.
 *
 * THE CLOCK IS FIXED. The status and the light depend on the moment the row is
 * judged ("no ticket six hours after on-blocks", "goods issue in an earlier
 * period"). FS_SEED_NOW sets it; the default is noon UTC on 27 September 2026,
 * the day after the JetBlue operation the rows belong to - the same day every
 * invoice in that window is dated. Judged against December instead, every
 * Sep uplift reads amber for an into-plane invoice "open 75 days", and a board
 * that is uniformly amber says nothing. last_derived_at is on the screen, so a
 * reader sees how old the judgement is, and Refresh all re-judges every row
 * against today.
 *
 * Run:  node tools/seed-sto-tracker.js [--write]
 * Without --write it reports what it would produce and changes nothing.
 */

process.env.CDS_ENV = 'development';

const fs = require('fs');
const path = require('path');

const PROJECT = path.resolve(__dirname, '..');
const cds = require(path.join(PROJECT, 'node_modules', '@sap', 'cds'));

const WRITE = process.argv.includes('--write');
const NOW = new Date(process.env.FS_SEED_NOW || '2026-09-27T12:00:00Z');
const BY = 'SEED_STO_TRACKER';

const OUT = {
    'fuelsphere.STO_TRACKER': 'fuelsphere-STO_TRACKER.csv',
    'fuelsphere.STO_TRACKER_EVENT': 'fuelsphere-STO_TRACKER_EVENT.csv',
    'fuelsphere.STO_TRACKER_NOTIFICATION': 'fuelsphere-STO_TRACKER_NOTIFICATION.csv'
};

function field(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    // NO LINE BREAK INSIDE A FIELD. A notification body is several lines,
    // and no other seed CSV here carries a quoted line break - so whether the
    // HANA table-data import reads one correctly is unproven. Flattened to
    // " | " in the seed only; a live notification keeps its lines.
    const s = String(v).replace(/\r?\n/g, ' | ');
    return /[;"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

(async () => {
    cds.env.requires.db = { kind: 'sqlite', credentials: { url: ':memory:' } };
    const model = await cds.load('*');
    await cds.deploy(model).to('sqlite::memory:');
    const { SELECT, DELETE } = cds.ql;
    const T = require(path.join(PROJECT, 'srv', 'lib', 'sto-tracker'));

    // A RE-RUN STARTS FROM NOTHING. The CSVs this writes are loaded by the
    // deploy above, and deriving on top of them would append a second set of
    // events to rows that already have them.
    for (const e of Object.keys(OUT)) await cds.db.run(DELETE.from(e));

    const res = await T.deriveAll(cds.db, { now: NOW });
    console.log(`as at ${NOW.toISOString()}: ${res.considered} bulk-supplied order(s), `
              + `${res.derived} derived, ${res.notified} notification(s), ${res.failed} failed`);

    const rows = await cds.db.run(SELECT.from('fuelsphere.STO_TRACKER').orderBy('flight_date', 'order_number'));
    const tally = (k) => rows.reduce((m, r) => (m[r[k] || '-'] = (m[r[k] || '-'] || 0) + 1, m), {});
    console.log('status:', tally('status'));
    console.log('light :', tally('traffic_light'));
    console.log('accrual basis:', tally('accrual_basis'));
    for (const r of rows.filter(r => r.traffic_light !== 'GREEN')) {
        console.log(`  ${r.traffic_light.padEnd(5)} ${r.order_number}  ${r.status.padEnd(12)} ${r.traffic_light_reason.slice(0, 110)}`);
    }

    if (!WRITE) {
        console.log('\nDRY RUN - nothing written. Re-run with --write.');
        return process.exit(0);
    }
    for (const [entity, file] of Object.entries(OUT)) {
        const data = await cds.db.run(SELECT.from(entity));
        const target = path.join(PROJECT, 'db', 'data', file);
        if (!data.length) {
            if (fs.existsSync(target)) fs.unlinkSync(target);
            console.log(`no rows for ${entity}; ${file} not written`);
            continue;
        }
        // The table's own column order, so the deployer reads each value into
        // the column it came from.
        const cols = Object.keys(data[0]);
        const lines = [cols.join(';')];
        for (const r of data) {
            // The audit columns are CAP's, stamped with the real clock and the
            // anonymous user of a headless run. The seed says who and when it
            // means: the seeder, at the judgement time above.
            const who = (u) => (!u || u === 'anonymous' ? BY : u);
            const row = { ...r, created_by: who(r.created_by), modified_by: who(r.modified_by) };
            if ('created_at' in row) row.created_at = NOW.toISOString();
            if ('modified_at' in row) row.modified_at = NOW.toISOString();
            lines.push(cols.map(c => field(row[c])).join(';'));
        }
        fs.writeFileSync(target, lines.join('\n') + '\n', 'utf8');
        console.log(`wrote ${data.length} rows to db/data/${file}`);
    }
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
