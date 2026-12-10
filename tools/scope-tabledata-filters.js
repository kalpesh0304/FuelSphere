#!/usr/bin/env node
/**
 * Scope a seed import to the rows it actually owns.
 *
 * ===========================================================================
 * THE DEPLOY THIS FIXES, 28 Oct 2026:
 *
 *   com.sap.hana.di.tabledata: The "include_filter" definitions match with 33
 *   records that already exist in the "FUELSPHERE_NUMBER_RANGES" table
 *   ...and then, once that was scoped:
 *   ...match with 8 records that already exist in the "FUELSPHERE_DEFUEL" table
 *
 * CAP emits `"include_filter": []` for seed data, and an EMPTY filter means
 * the import claims the WHOLE table. HDI then refuses to take ownership of
 * rows it did not create - correctly, because taking them would mean deleting
 * them on the next deploy.
 *
 * THAT IS FINE FOR MASTER DATA, where the seed IS the table. It breaks on any
 * table the APPLICATION also writes:
 *
 *   NUMBER_RANGES   every ticket, order and memo number allocated since the
 *                   last deploy. Deleting these would re-issue used numbers.
 *   DEFUEL          every defuel recorded through the app.
 *   CREDIT_MEMOS    every credit memo entered through the app, from the day
 *                   the app got a Create button.
 *   the valuation   every ledger and balance row a defuel posted.
 *
 * HOW IT IS SCOPED. Each seeder stamps CREATED_BY with its own name, and the
 * application stamps a user or a service. So one filter entry - CREATED_BY =
 * the seeder - gives the import exactly its own rows and nothing else. That
 * is one entry instead of twelve thousand, and it stays correct as the seed
 * grows.
 *
 * NUMBER_RANGES is the exception: a counter carries no stamp, so it is scoped
 * by the four range keys the CSV actually contains.
 *
 * WHERE IT RUNS, AND WHY THAT MATTERS. Inside mta.yaml's `before-all`, after
 * `cds build --production` and before packaging. cds build regenerates gen/
 * wholesale, so patching those files from outside the build is erased by the
 * next one - which is exactly how this failed twice on 28 Oct after it had
 * supposedly been fixed.
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');

const GEN = path.resolve(__dirname, '..', 'gen', 'db', 'src', 'gen', 'data');

/**
 * SPLIT A CSV LINE HONOURING QUOTES, because a bare split(';') silently
 * shifts every field after a quoted one that contains a semicolon - and a
 * shifted field is read as the WRONG COLUMN, which is worse than a crash.
 *
 * MEASURED, 10 Dec 2026. The JFK bulk storage row carried the note
 * "...held in tank-farm plant B6JT; roughly one JFK departure in ten..."
 * - the first seed row in STORAGE_LOCATION with a semicolon inside quotes.
 * CREATED_BY is column 14 of 17 there, AFTER the note, so the split read
 * `created_at` as the stamp and emitted an include_filter of
 *
 *     CREATED_BY in SEED_DEFUEL, SEED_STORAGE_LOCATIONS,
 *                   SEED_BULK_STORAGE, 2026-12-10T00:00:00Z
 *
 * with SEED_JFK_BULK ABSENT. The row the whole deploy existed to add did
 * not satisfy its own table's filter.
 *
 * THE OTHER THREE AFFECTED FILES ESCAPED BY LUCK, NOT BY DESIGN: DEFUEL,
 * FLIGHT_SUPPLIER_MAP and STATION_SUPPLIER_MAP all have shifted rows too,
 * but their CREATED_BY sits at index 2 or 3, BEFORE the quoted note, so the
 * stamp was read correctly. Fixing the parser rather than the note text is
 * what stops the next column added to any of them re-breaking this.
 *
 * NEWLINES INSIDE A QUOTED FIELD ARE STILL NOT SUPPORTED - the line split
 * upstream of this has already happened. The seed rule is that no field
 * contains a line break (enforced for STO_TRACKER_NOTIFICATION in 27dacad);
 * this function assumes it holds.
 */
function splitCsvLine(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inQuotes) {
            if (c === '"') {
                if (line[i + 1] === '"') { cur += '"'; i += 1; }   // "" escape
                else inQuotes = false;
            } else cur += c;
        } else if (c === '"') {
            inQuotes = true;
        } else if (c === ';') {
            out.push(cur);
            cur = '';
        } else {
            cur += c;
        }
    }
    out.push(cur);
    return out;
}

const RUNTIME_WRITTEN = {
    // A counter has no stamp, so it is scoped by the keys in the CSV.
    'fuelsphere-NUMBER_RANGES': { by: 'keys', keys: ['RANGE_KEY'] },

    // Seeded AND written by the application. One filter entry each.
    'fuelsphere-DEFUEL':
        { by: 'stamp', column: 'CREATED_BY', value: 'SEED_DEFUEL_SCENARIOS' },
    'fuelsphere-FUEL_STOCK_MOVEMENT_LEDGER':
        { by: 'stamp', column: 'CREATED_BY', value: 'SEED_FIFO_VALUATION' },
    'fuelsphere-FUEL_STOCK_BALANCE':
        { by: 'stamp', column: 'CREATED_BY', value: 'SEED_FIFO_VALUATION' },

    // THE CREDIT MEMO SEED, scoped BEFORE the app could write one. Its
    // CREATED_BY is a finance user rather than a seeder stamp - the scenario
    // reads as a clerk's own work on purpose - so there is nothing to filter
    // on but the keys, and there are four of each. CREDIT_MEMO_LINES has no
    // audit columns at all, so keys are the only scope it can have.
    'fuelsphere-CREDIT_MEMOS': { by: 'keys', keys: ['ID'] },
    'fuelsphere-CREDIT_MEMO_LINES': { by: 'keys', keys: ['ID'] },

    // ---- THE TWO SUPPLIER MAPS, 9 Dec 2026 -----------------------------
    //
    // SEEDED AND WRITTEN SINCE THE DAY THE MAPPING APPS SHIPPED, and never
    // scoped - so their imports claimed the whole table and every HDI deploy
    // deleted the rows a consultant had entered. Found while adding
    // self-supply, which is CONFIGURED IN EXACTLY THESE TWO TABLES: without
    // this, a station ticked as self-supplied reverts to a vendor at the next
    // deploy, and the only evidence is a posting that starts failing.
    //
    // 'stamps' RATHER THAN 'stamp' because each seed carries several: the
    // station map has MIGRATION_DESIGNATIONS, SEED_TP_COMMERCIAL and
    // SEED_CARRIER_LOOKUP, the flight map has MIGRATION_DESIGNATIONS and
    // SEED_INTO_PLANE. Listing them here would go stale the first time a
    // seeder was added, so the distinct values are READ FROM THE CSV - a
    // handful of filter entries instead of three hundred keys, and it stays
    // correct as the seed grows, which is the rule this whole file follows.
    'fuelsphere-STATION_SUPPLIER_MAP': { by: 'stamps', column: 'CREATED_BY' },
    'fuelsphere-FLIGHT_SUPPLIER_MAP': { by: 'stamps', column: 'CREATED_BY' },

    // ---- STORAGE_LOCATION, 9 Dec 2026 ---------------------------------
    //
    // THE THIRD TABLE WITH THE SAME DEFECT, found the same way: Defuel
    // Configuration MAINTAINS these rows - the mapping guard CAR416 tells
    // the user to go and add one - and the import claimed the whole table,
    // so every HDI deploy deleted every tank anybody had configured.
    //
    // IT MATTERS MORE NOW THAN IT DID: a BULK tank farm is what a stock
    // transport order is issued from, so a deploy that deletes it does not
    // just lose a row - it stops the self-supply posting at every station
    // that was configured by hand, and the symptom appears at the wing.
    'fuelsphere-STORAGE_LOCATION': { by: 'stamps', column: 'CREATED_BY' },

    // ---- THE STO TRACKER CONFIGURATION, 9 Dec 2026 --------------------
    //
    // SEEDED AND MAINTAINED BY HAND, which is the pair that needs scoping.
    // Both are draft-enabled on StoTrackerService so a controller adds a
    // carrier threshold row and a station notification rule through the app,
    // and an unscoped import would delete every one of them on the next
    // deploy - taking the carrier's tolerances with it and silently judging
    // every STO by the built-in defaults instead.
    'fuelsphere-STO_TRACKER_RULE': { by: 'stamps', column: 'CREATED_BY' },
    'fuelsphere-STO_NOTIFICATION_RULE': { by: 'stamps', column: 'CREATED_BY' },
    // ---- THE STO TRACKER ROWS THEMSELVES, 10 Dec 2026 -----------------
    //
    // SEEDED NOW (tools/seed-sto-tracker.js, stamped SEED_STO_TRACKER) AND
    // WRITTEN BY THE APP: every order or ticket saved against own bulk
    // storage derives a tracker row, its events and its notifications. An
    // unscoped import would claim the whole table - the 28 Oct failure mode
    // on NUMBER_RANGES and DEFUEL - and delete every row derived in BTP.
    'fuelsphere-STO_TRACKER': { by: 'stamps', column: 'CREATED_BY' },
    'fuelsphere-STO_TRACKER_EVENT': { by: 'stamps', column: 'CREATED_BY' },
    'fuelsphere-STO_TRACKER_NOTIFICATION': { by: 'stamps', column: 'CREATED_BY' }
};

let patched = 0;

for (const [base, rule] of Object.entries(RUNTIME_WRITTEN)) {
    const td = path.join(GEN, base + '.hdbtabledata');
    const csv = path.join(GEN, base + '.csv');
    if (!fs.existsSync(td) || !fs.existsSync(csv)) continue;

    const doc = JSON.parse(fs.readFileSync(td, 'utf8'));
    const imp = doc.imports && doc.imports[0];
    if (!imp || !imp.import_settings) continue;

    const existing = imp.import_settings.include_filter;
    if (Array.isArray(existing) && existing.length > 0) continue;   // already scoped

    let filter;
    let how;

    if (rule.by === 'stamp') {
        // ONE ENTRY: everything this seeder wrote, and nothing else.
        filter = [{ [rule.column]: rule.value }];
        how = rule.column + '=' + rule.value;
    } else if (rule.by === 'stamps') {
        // SEVERAL SEEDERS, ONE TABLE. The distinct values are read from the
        // CSV rather than listed in this file, so adding a seeder cannot
        // silently narrow the filter and start deleting its rows.
        //
        // AN ARRAY OF OBJECTS IS AN OR in an HDI include_filter, and the keys
        // inside one object are an AND - so one object per stamp is exactly
        // "every row any of these seeders wrote, and nothing else".
        const text = fs.readFileSync(csv, 'utf8');
        const lines = text.split('\n').map((l) => l.replace('\r', '')).filter((l) => l.trim());
        const cols = splitCsvLine(lines[0]).map((c) => c.trim().toUpperCase());
        const at = cols.indexOf(rule.column);
        if (at < 0) {
            console.error('  ' + base + ': no ' + rule.column + ' column in the CSV - left alone');
            continue;
        }
        const seen = [];
        for (const l of lines.slice(1)) {
            const v = (splitCsvLine(l)[at] || '').trim();
            if (v && !seen.includes(v)) seen.push(v);
        }
        if (!seen.length) {
            console.error('  ' + base + ': ' + rule.column + ' is empty in every row - left alone');
            continue;
        }
        filter = seen.map((v) => ({ [rule.column]: v }));
        how = rule.column + ' in ' + seen.join(', ');
    } else {
        const text = fs.readFileSync(csv, 'utf8');
        const lines = text.split('\n').map((l) => l.replace('\r', '')).filter((l) => l.trim());
        const cols = splitCsvLine(lines[0]).map((c) => c.trim().toUpperCase());
        const idx = rule.keys.map((k) => cols.indexOf(k));
        if (idx.some((i) => i < 0)) {
            console.error('  ' + base + ': key column(s) not in the CSV header - left alone');
            continue;
        }
        filter = lines.slice(1).map((l) => {
            const f = splitCsvLine(l);
            const row = {};
            rule.keys.forEach((k, n) => { row[k] = (f[idx[n]] || '').trim(); });
            return row;
        });
        how = filter.length + ' row(s) by ' + rule.keys.join(', ');
    }

    imp.import_settings.include_filter = filter;
    fs.writeFileSync(td, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    console.log('  ' + base + ': scoped to ' + how);
    patched += 1;
}

console.log(patched ? 'scoped ' + patched + ' import(s)' : 'nothing to scope');
