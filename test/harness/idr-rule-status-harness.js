/**
 * IDR RULE STATUS — WHAT RAN, WHAT PASSED, AND WHAT NOBODY LOOKED AT.
 *
 * The proposal's §4 correction. One row per document per applicable rule,
 * so a rule that PASSED and a rule that NEVER RAN stop being the same
 * absence — which is all a join to INVOICE_EXCEPTIONS could ever produce.
 *
 * WHAT EACH CRITERION IS FOR, AND HOW IT FAILS. Written at the moment of
 * writing the assertion, not afterwards, because afterwards the question
 * has quietly become "does it pass".
 *
 *   EXIT-1  the five sum                    fails if a verdict is recorded
 *                                           under no status, or a counter is
 *                                           written from something other
 *                                           than the rows
 *   EXIT-2  the five are COMPLETE           fails if a rule is silently never
 *                                           recorded. THE SUM CANNOT CATCH
 *                                           THIS - it held on all thirteen
 *                                           invoices while INV470 was missing
 *                                           from ten of them
 *   EXIT-3  seed equals computation         fails if the seed goes stale
 *   EXIT-4  the cascade is grey, not green  fails if a rung below a failure
 *                                           is recorded as PASSED - the
 *                                           join-by-absence defect itself
 *   EXIT-5  every NOT_APPLICABLE gives a
 *           reason                          fails if a verdict says "did not
 *                                           apply" and cannot say why, which
 *                                           is indistinguishable from a rule
 *                                           nobody bothered to record
 *   EXIT-6  the rows the FACET will show    fails if the table's own sort
 *                                           puts grey above red, or a visible
 *                                           row has a blank in a bound column
 *   EXIT-7  exceptions unchanged            fails if the verdict recorder
 *                                           altered what gets raised
 */
const PROJECT = require('node:path').resolve(__dirname, '..', '..');
process.env.CDS_ENV='development'; process.env.CDS_REQUIRES_DB_KIND='sqlite';
process.env.CDS_REQUIRES_DB_CREDENTIALS_URL=':memory:';
const cds=require(`${PROJECT}/node_modules/@sap/cds`);
const assert=require('node:assert');
const test=cds.test(PROJECT); const out=s=>process.stdout.write('      '+s+'\n');
const db=()=>cds.connect.to('db');
const O='/odata/v4/invoice';
const C=require(`${PROJECT}/srv/lib/invoice-checks`);

// Header rules are evaluated once per DOCUMENT; the rest once per LINE.
// Named here rather than derived, so that moving a rule between the two is a
// visible edit rather than a silent change in what "complete" means.
const HEADER_RULES = ['INV459','INV460','INV461','INV454','INV473'];
const { validateAll } = require(`${PROJECT}/tools/lib/arrival-order`);   // the seed tool's ordering, shared

const runAll = async () => {
    const invs = await (await db()).run(SELECT.from('fuelsphere.INVOICES').columns('ID','invoice_number'));
    // In ARRIVAL order where a duplicate came later, as the seed was
    // computed: an original is validated before its duplicate exists (F6).
    await validateAll(await db(), cds.ql, invs, i => test.POST(`${O}/Invoices(ID=${i.ID},IsActiveEntity=true)/InvoiceService.validateForPosting`, {}));
    return invs;
};

describe('IDR rule status — the verdicts, and the counters over them', () => {

    it('EXIT-1  the five counters SUM, on every invoice, seeded and re-run', async () => {
        const check = async (when) => {
            // KEYED ON ID, NEVER ON invoice_number. INV-WFS-2026W21-003 is
            // a DELIBERATELY SEEDED DUPLICATE supplier number, so a lookup
            // by number matches two documents and counts one's rows against
            // the other's counter. Caught by this criterion failing on the
            // one invoice the seed exists to make ambiguous.
            const rows = await (await db()).run(SELECT.from('fuelsphere.INVOICES')
                .columns('ID','invoice_number','rules_evaluated','rules_passed','rules_failed',
                         'rules_bypassed','rules_not_applicable'));
            assert.ok(rows.length, 'no invoices to check');
            for (const r of rows) {
                const sum = r.rules_passed + r.rules_failed + r.rules_bypassed + r.rules_not_applicable;
                assert.strictEqual(sum, r.rules_evaluated,
                    `${when}: ${r.invoice_number} does not sum — ${r.rules_evaluated} evaluated but `
                  + `${r.rules_passed}+${r.rules_failed}+${r.rules_bypassed}+${r.rules_not_applicable}=${sum}. `
                  + `A verdict was written under a status none of the four counts.`);
                // AND AGAINST THE ROWS, not only against each other. Four
                // numbers can agree with one another and with nothing else.
                const actual = await (await db()).run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
                    .columns('count(*) as n').where({ invoice_ID: r.ID }));
                assert.strictEqual(actual[0].n, r.rules_evaluated,
                    `${when}: ${r.invoice_number} claims ${r.rules_evaluated} evaluated and `
                  + `${actual[0].n} rows exist. The counter is not counting the rows.`);
            }
            return rows.length;
        };
        const seeded = await check('as seeded');
        await runAll();
        const rerun = await check('after re-running every check');
        out(`${seeded} invoices sum as seeded; ${rerun} sum after a full re-run`);
    });

    it('EXIT-2  COMPLETE, not merely consistent — the sum cannot catch a missing rule', async () => {
        // THIS IS THE CRITERION THE SUM COULD NOT BE. A sum over what is
        // present says nothing about what is absent: it held on all thirteen
        // invoices while INV470 was missing from ten of them and INV452 from
        // one. Both came from an edit that aborted after its first change.
        const d = await db();
        // UNIMPLEMENTED RULES ARE HEADER-LEVEL, ALWAYS. A rule nothing calls
        // did not fail to apply to a LINE - it did not run at all, so it
        // gets one verdict per document rather than one per line. INV453 is
        // the first: registered with is_implemented = false so the gap
        // between the 23 the specification names and the 22 the code runs
        // is visible rather than silent.
        const reg = await C.loadRegistry('2026-09-01');
        const registry = [...reg.keys()];
        const unimplemented = registry.filter(c => C.notImplemented(reg.get(c)));
        const headerRules = [...HEADER_RULES, ...unimplemented];
        const lineRules = registry.filter(c => !headerRules.includes(c));
        assert.ok(registry.length >= 20 && lineRules.length >= 15,
            `instrument check: registry looks wrong — ${registry.length} rules, ${lineRules.length} line rules`);

        const invs = await d.run(SELECT.from('fuelsphere.INVOICES').columns('ID','invoice_number'));
        let checked = 0;
        for (const inv of invs) {
            const items = await d.run(SELECT.from('fuelsphere.INVOICE_ITEMS')
                .columns('ID','line_number').where({ invoice_ID: inv.ID }));
            const rows = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
                .columns('check_code','invoice_item_ID').where({ invoice_ID: inv.ID }));
            const have = new Set(rows.map(r => `${r.check_code}|${r.invoice_item_ID || ''}`));

            const missing = [];
            for (const c of headerRules) if (!have.has(`${c}|`)) missing.push(`${c} (header)`);
            for (const it of items) for (const c of lineRules)
                if (!have.has(`${c}|${it.ID}`)) missing.push(`${c} line ${it.line_number}`);
            assert.strictEqual(missing.length, 0,
                `${inv.invoice_number}: ${missing.length} rule(s) NEVER RECORDED A VERDICT — `
              + `${missing.slice(0,4).join(', ')}. The counters would still sum, and the screen `
              + `would under-report by exactly this much.`);

            const dupes = rows.length - have.size;
            assert.strictEqual(dupes, 0, `${inv.invoice_number}: ${dupes} duplicate verdict(s)`);
            assert.strictEqual(rows.length, headerRules.length + lineRules.length * items.length,
                `${inv.invoice_number}: ${rows.length} verdicts, expected `
              + `${headerRules.length} + ${lineRules.length} x ${items.length} lines`);
            checked++;
        }
        out(`${checked} invoices complete: ${headerRules.length} header (incl. ${unimplemented.length} `
          + `unimplemented: ${unimplemented.join(',') || 'none'}) + ${lineRules.length} line rules x lines, `
          + `no gaps, no duplicates`);
    });

    it('EXIT-3  the seeded verdicts ARE the computed verdicts — READ FROM THE CSV', async () => {
        // THIS CRITERION WAS VACUOUS ON ITS FIRST WRITING AND THE PLANT IS
        // WHAT SAID SO. It read `before` from the DATABASE, then re-ran the
        // checks, then compared. But EXIT-1 above already re-runs every
        // check, so by the time this executed the seed had been overwritten
        // and it compared THE COMPUTATION TO ITSELF - true whatever the CSV
        // says. Flipping a seeded NOT_APPLICABLE to PASSED did not fail it.
        //
        // Third instance of this shape in a week, and this one landed in a
        // harness carrying the rule at the top of its own file. It reads the
        // CSV now: the authored artefact against the computation, which is
        // what the criterion claims and what makes it independent of the
        // order mocha happens to run the others in.
        const fs = require('node:fs');
        const csv = fs.readFileSync(`${PROJECT}/db/data/fuelsphere-IDR_RULE_STATUS.csv`, 'utf8')
            .trim().split('\n');
        const cols = csv[0].split(';');
        const ix = n => { const i = cols.indexOf(n);
                          assert.ok(i >= 0, `instrument check: no ${n} column in the seed CSV`); return i; };
        const [cInv, cCode, cItem, cStat] =
            ['invoice_ID','check_code','invoice_item_ID','status'].map(ix);
        const seeded = new Set(csv.slice(1).map(l => {
            const f = l.split(';');
            return `${f[cInv]}|${f[cCode]}|${f[cItem]}|${f[cStat]}`;
        }));
        assert.ok(seeded.size > 300, `instrument check: only ${seeded.size} seeded verdicts parsed`);

        await runAll();
        const computed = new Set((await (await db()).run(SELECT.from('fuelsphere.IDR_RULE_STATUS')))
            .map(r => `${r.invoice_ID}|${r.check_code}|${r.invoice_item_ID || ''}|${r.status}`));

        const gone = [...seeded].filter(k => !computed.has(k));
        const born = [...computed].filter(k => !seeded.has(k));
        assert.deepStrictEqual([gone.length, born.length], [0, 0],
            `the seed is stale: ${gone.length} seeded verdict(s) the computation does not produce `
          + `(${gone.slice(0,3).join(' / ')}) and ${born.length} it produces that were not seeded `
          + `(${born.slice(0,3).join(' / ')})`);
        out(`${seeded.size} verdicts in the CSV, identical to what the run computes`);
    });

    it('EXIT-4  BELOW A FAILED RUNG THE CASCADE IS GREY, NEVER GREEN', async () => {
        // THE DEFECT ITSELF, ASSERTED. A line whose ticket is missing fails
        // INV450; INV462, INV463, INV464 and INV466 have nothing to look at.
        // Join-by-absence renders all four PASSED. If any of them is PASSED
        // here, the entity has been built and is lying in the same way.
        const d = await db();
        const BELOW = ['INV462','INV463','INV464','INV466'];
        const failedTicket = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .columns('invoice_ID','invoice_item_ID','line_number')
            .where({ check_code: 'INV450', status: 'FAILED' }));
        assert.ok(failedTicket.length,
            'instrument check: no line fails INV450 in the seed, so this criterion proves nothing');

        let asserted = 0;
        for (const f of failedTicket) {
            const below = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
                .columns('check_code','status','na_reason')
                .where({ invoice_ID: f.invoice_ID, invoice_item_ID: f.invoice_item_ID,
                         check_code: { in: BELOW } }));
            assert.strictEqual(below.length, BELOW.length,
                `line ${f.line_number}: only ${below.length} of the ${BELOW.length} rungs below INV450 recorded anything`);
            for (const b of below) {
                assert.strictEqual(b.status, 'NOT_APPLICABLE',
                    `line ${f.line_number}: ${b.check_code} is ${b.status} below a FAILED INV450. `
                  + `Nothing evaluated it, and ${b.status === 'PASSED' ? 'PASSED is the join-by-absence lie' : 'that verdict cannot be right'}.`);
                assert.ok(b.na_reason && b.na_reason.length > 20,
                    `${b.check_code} did not run and does not say why`);
                asserted++;
            }
        }
        out(`${failedTicket.length} line(s) fail INV450; all ${asserted} rungs below them are `
          + `NOT_APPLICABLE with a reason, none PASSED`);
    });

    it('EXIT-5  every NOT_APPLICABLE says why, and no other verdict claims one', async () => {
        const d = await db();
        const rows = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .columns('check_code','status','na_reason','line_number','invoice_ID'));
        const naked = rows.filter(r => r.status === 'NOT_APPLICABLE' && !(r.na_reason || '').trim());
        assert.strictEqual(naked.length, 0,
            `${naked.length} NOT_APPLICABLE verdict(s) carry no reason — indistinguishable from a rule `
          + `nobody bothered to record: ${naked.slice(0,3).map(r => r.check_code).join(', ')}`);
        // And the other direction: a PASSED row with an na_reason would mean
        // the two branches got crossed somewhere.
        const crossed = rows.filter(r => r.status !== 'NOT_APPLICABLE' && (r.na_reason || '').trim());
        assert.strictEqual(crossed.length, 0,
            `${crossed.length} verdict(s) that are not NOT_APPLICABLE carry a "did not run" reason`);
        const na = rows.filter(r => r.status === 'NOT_APPLICABLE').length;
        out(`${na} of ${rows.length} verdicts are NOT_APPLICABLE, every one with a reason; `
          + `0 crossed the other way`);
    });

    it('EXIT-6  THE ROWS THE FACET WILL SHOW — its own sort, its own columns', async () => {
        // Not "the data exists". The facet's own $orderby, and every visible
        // row carrying a value in every bound column. This is where the
        // criticality-as-sort-key error was caught: ascending criticality
        // puts 0 (neutral) above 1 (red), so sixteen grey rows would have
        // rendered above the one red one.
        const inv = await (await db()).run(SELECT.one.from('fuelsphere.INVOICES')
            .columns('ID','invoice_number').where({ invoice_number: 'INV-BPUK-20260325-001' }));
        assert.ok(inv, 'instrument check: INV-BPUK-20260325-001 is gone from the seed');

        const VISIBLE = 8;
        const { data } = await test.GET(
            `${O}/Invoices(ID=${inv.ID},IsActiveEntity=true)/rule_statuses`
          + `?$select=check_code,line_number,status,na_reason,statusCriticality,verdictRank`
          + `&$expand=rule($select=check_name)`
          + `&$orderby=verdictRank,line_number,check_code&$top=${VISIBLE}`);
        assert.strictEqual(data.value.length, VISIBLE,
            `the facet can only show ${data.value.length} rows`);

        // THE RED ROW IS FIRST. Sorting on statusCriticality instead would
        // put NOT_APPLICABLE here and this is the assertion that says so.
        assert.strictEqual(data.value[0].status, 'FAILED',
            `the first row of the table is ${data.value[0].status}, not FAILED. If the sort was moved `
          + `to statusCriticality, note that 0 is NEUTRAL and 1 is RED, so ascending buries the `
          + `finding under sixteen grey rows.`);
        for (const [n, r] of data.value.entries()) {
            assert.ok(r.rule && r.rule.check_name,
                `visible row ${n+1} (${r.check_code}) has no rule.check_name — the "What it checks" column is blank`);
            assert.ok(r.status && r.verdictRank,
                `visible row ${n+1} has no verdict`);
            if (r.status === 'NOT_APPLICABLE') assert.ok(r.na_reason,
                `visible row ${n+1} says it did not run and the reason column is blank`);
        }
        // And the rank is monotone, which is what "sorted" means.
        const ranks = data.value.map(r => r.verdictRank);
        assert.deepStrictEqual(ranks, [...ranks].sort((a,b)=>a-b), `rows are not in rank order: ${ranks}`);
        out(`${inv.invoice_number}: row 1 is ${data.value[0].check_code} FAILED, then ranks `
          + `${ranks.join(',')}; no blank cell in any visible row`);
    });

    it('EXIT-8  GREY IS DETERMINED BY CASCADE DEPTH — same depth, same grey, exactly', async () => {
        // THE ARGUMENT FOR THE STATUS COLUMN, AS A MEASUREMENT.
        //
        // "A join cannot say WHEN a rule passed" is true and weak. The strong
        // form: the number of rules a join would have shown green RISES WITH
        // THE SEVERITY OF THE FIRST FAILURE, because each rung is applicable
        // only if the one above it succeeded. The worse the document, the
        // more the join overstates - least trustworthy exactly where it
        // matters most.
        //
        // WHAT THIS ASSERTS, AND WHAT IT DOES NOT.
        //
        // It first asserted monotonicity, and A PLANT SHOWED THAT CANNOT
        // FAIL. Ungating rung 5 from rung 4 broke the gating and left the
        // means still descending (6 -> 5, still under 11); removing the
        // gating ENTIRELY also left them descending. Monotonicity is a
        // property of "downstream checks need upstream results", which is
        // the data flow rather than the code, so asserting it guards
        // nothing. EXIT-3 caught that plant, one criterion earlier.
        //
        // So this asserts the sharper thing the measurement actually showed:
        // ZERO VARIANCE WITHIN EACH DEPTH. Grey is not correlated with
        // cascade depth, it is DETERMINED by it - every line failing at rung
        // 1 carries exactly 14, every fully-resolved line exactly 3. That
        // fails the moment a rule's applicability depends on anything other
        // than how far the cascade got, which is a real change and one
        // nobody would announce.
        const d = await db();
        const CASCADE = ['INV450','INV462','INV463','INV464','INV466'];
        const rows = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .columns('invoice_item_ID','line_number','check_code','status')
            .where({ invoice_item_ID: { '!=': null } }));
        const byLine = new Map();
        for (const r of rows) {
            if (!byLine.has(r.invoice_item_ID)) byLine.set(r.invoice_item_ID, []);
            byLine.get(r.invoice_item_ID).push(r);
        }
        assert.ok(byLine.size >= 10, `instrument check: only ${byLine.size} lines to measure over`);

        // ---- THE SECOND AXIS, WRITTEN DOWN - 13 Oct 2026 -----------------
        //
        // This bucketed on cascade depth alone and asserted one grey count per
        // depth. It broke the day a second kind of line existed, and the
        // failure message asked for exactly this: "applicability has started
        // depending on something other than how far the cascade got, and
        // whatever that something is, nobody wrote it down."
        //
        // IT IS WHETHER THE LINE STATES A PO. INV465 compares the PO the
        // supplier printed against the one we resolved; with no printed PO
        // there is nothing to compare, so it is NOT_APPLICABLE and the line
        // carries one more grey. Measured: of 2,484 fully resolved lines,
        // 1,766 state a PO and are grey on INV470/471/472, and 718 state none
        // and are grey on INV465 as well.
        //
        // NOT KEYED ON charge_type, though every one of those 718 happens to
        // be an into-plane line. SEVEN FUEL LINES ALSO STATE NO PO, and
        // bucketing by charge type would put them in with the 1,769 that do
        // and hide a genuine inconsistency behind a correlation.
        const statesPo = new Map((await d.run(SELECT.from('fuelsphere.INVOICE_ITEMS')
            .columns('ID', 'po_number'))).map(i => [i.ID, Boolean(i.po_number)]));

        const bucket = new Map();
        for (const [id, rs] of byLine) {
            let depth = CASCADE.length;
            for (let i = 0; i < CASCADE.length; i++) {
                const v = rs.find(r => r.check_code === CASCADE[i]);
                if (v && v.status === 'FAILED') { depth = i; break; }
            }
            const key = `${depth}|${statesPo.get(id) ? 'po' : 'nopo'}`;
            if (!bucket.has(key)) bucket.set(key, []);
            bucket.get(key).push({ id, na: rs.filter(r => r.status === 'NOT_APPLICABLE').length });
        }
        const depthOf = (k) => Number(String(k).split('|')[0]);
        const seen = [...bucket.keys()].sort((a, b) => depthOf(a) - depthOf(b)
            || String(a).localeCompare(String(b)));
        assert.ok(seen.length >= 3,
            `instrument check: lines fail at only ${seen.length} distinct depth(s), so this proves little`);

        const report = [];
        for (const key of seen) {
            const b = bucket.get(key);
            const dep = depthOf(key);
            const counts = [...new Set(b.map(x => x.na))];
            const label = (dep === CASCADE.length ? 'resolved' : `rung${dep + 1}`)
                + (String(key).endsWith('|nopo') ? '/no-stated-PO' : '');
            assert.strictEqual(counts.length, 1,
                `${b.length} lines all first fail at ${label} and carry DIFFERENT grey counts `
              + `(${counts.sort((a,c)=>a-c).join(', ')}). Applicability has started depending on something `
              + `other than how far the cascade got and whether the line states a PO, and whatever that `
              + `something is, nobody wrote it down.`);
            report.push(`${label}=${counts[0]}`);
        }

        // MONOTONICITY IS CHECKED WITHIN ONE PO BUCKET, not across both.
        // Comparing a no-stated-PO line at one depth against a stated-PO line
        // at the next would compare two different questions, and grey would
        // appear to rise for a reason that is not depth.
        for (const flavour of ['po', 'nopo']) {
            let prev = Infinity;
            for (const key of seen.filter(k => String(k).endsWith('|' + flavour))) {
                const n = bucket.get(key)[0].na;
                assert.ok(n <= prev, `grey rose at ${key} within the ${flavour} bucket`);
                prev = n;
            }
        }
        out(`${byLine.size} lines, grey per line by first failing rung and stated PO: `
          + `${report.join('  ')} — exact within each bucket`);
    });

    it('EXIT-9  RUNG 5 IS EXERCISED, and what sits below it is asserted', async () => {
        // REPLACED 10 Dec 2026, AS THE CRITERION IT REPLACES DEMANDED. Until
        // then INV466 - no goods receipt - failed on no seeded line, and this
        // criterion said so and was written to break the day that changed.
        // It broke: the JFK bulk-storage seed (tools/seed-jfk-bulk-storage.py)
        // carries uplifts whose goods issue posted and whose goods receipt did
        // not, one whose goods issue S/4 refused, and one with nothing posted
        // yet - and the agent billed the into-plane service on each. Those
        // handling lines resolve a purchasing document (the STO) and no GR,
        // which is rung 5 failing for a real reason.
        //
        // WHAT IS ASSERTED NOW IS THE ARM, NOT ITS ABSENCE. On every line
        // that fails INV466: rung 4 PASSED (a PO resolved - otherwise rung 5
        // is never reached), the order-and-GR duplicate key is NOT_APPLICABLE
        // naming INV466 (the key is incomplete, not unique), a HARD gating
        // exception backs the verdict, the line records a PO and no GR, and
        // its invoice is GATED.
        const d = await db();
        const CASCADE = ['INV450','INV462','INV463','INV464','INV466'];
        const hits = {};
        for (const c of CASCADE) {
            const n = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
                .columns('count(*) as n').where({ check_code: c, status: 'FAILED' }));
            hits[c] = n[0].n;
        }
        for (const c of CASCADE) assert.ok(hits[c] > 0,
            `${c} fails on no line - that arm of the cascade is asserted only by construction`);

        const failed = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .where({ check_code: 'INV466', status: 'FAILED' }));
        for (const v of failed) {
            const at = { invoice_item_ID: v.invoice_item_ID };
            const [r4] = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS').where({ ...at, check_code: 'INV464' }));
            assert.ok(r4 && r4.status === 'PASSED', `line ${v.invoice_item_ID}: INV466 failed but INV464 is ${r4 && r4.status}`);
            const [dup] = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS').where({ ...at, check_code: 'INV474' }));
            assert.ok(dup && dup.status === 'NOT_APPLICABLE' && /INV466/.test(dup.na_reason || ''),
                `line ${v.invoice_item_ID}: INV474 should be NOT_APPLICABLE naming INV466, is ${dup && dup.status}`);
            const [exc] = await d.run(SELECT.from('fuelsphere.INVOICE_EXCEPTIONS')
                .where({ ...at, check_code: 'INV466' }));
            assert.ok(exc && exc.severity === 'HARD_ERROR' && (exc.is_gating === true || exc.is_gating === 1),
                `line ${v.invoice_item_ID}: no HARD gating INV466 exception behind the verdict`);
            const [line] = await d.run(SELECT.from('fuelsphere.INVOICE_ITEMS').where({ ID: v.invoice_item_ID }));
            assert.ok(line.resolved_po_number && !line.resolved_gr_number,
                `line ${v.invoice_item_ID}: expected a resolved PO and no GR, got ${line.resolved_po_number}/${line.resolved_gr_number}`);
            const [inv] = await d.run(SELECT.from('fuelsphere.INVOICES').where({ ID: v.invoice_ID }));
            assert.strictEqual(inv.posting_gate, 'GATED', `${inv.invoice_number} carries an INV466 and is not gated`);
        }
        out(`cascade failures in the seed: `
          + CASCADE.map(c => `${c}=${hits[c]}`).join('  ')
          + `  — rung 5 exercised on ${failed.length} line(s), each with PO, no GR, INV474 not applicable, invoice gated`);
    });

    it('EXIT-10  COMPONENT COVERAGE IS UNEXERCISED BY DATA — D54, and says so', async () => {
        // THE FLOOR OF 3 ON A FULLY RESOLVED LINE IS NOT THE CASCADE.
        //
        // component_breakdown is null on every DERIVED_PRICES row, so INV471
        // and INV472 have never run on any line, ever. They are grey on 14 of
        // 14 resolved lines for a reason that has nothing to do with the
        // document being read.
        //
        // A clean invoice therefore reads "3 not checked" and someone will
        // call that close enough. The counter is honest; the inference from
        // it would not be. This criterion is where that sentence lives so it
        // is not only in a defect row.
        //
        // NOT FIXED HERE, deliberately: authoring a component breakdown is a
        // pricing decision, and inventing one to improve a counter would be
        // the first figure in this system typed to make a screen look
        // better. The day a real one is authored this criterion fails and
        // asks for a test of the comparison instead.
        const d = await db();
        const dp = await d.run(SELECT.from('fuelsphere.DERIVED_PRICES')
            .columns('ID','is_current','component_breakdown'));
        const withBreakdown = dp.filter(r => r.component_breakdown);
        assert.strictEqual(withBreakdown.length, 0,
            `${withBreakdown.length} of ${dp.length} DERIVED_PRICES rows now carry a component_breakdown — `
          + `INV471/INV472 have become testable and this criterion should be REPLACED by one that `
          + `asserts the charge-versus-contract comparison`);

        // And the consequence, stated rather than left to be inferred: every
        // fully resolved line carries these two as NOT_APPLICABLE.
        const na = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .columns('check_code','status').where({ check_code: { in: ['INV471','INV472'] } }));
        const ran = na.filter(r => r.status !== 'NOT_APPLICABLE');
        assert.strictEqual(ran.length, 0,
            `${ran.length} component-coverage verdict(s) are not NOT_APPLICABLE, which contradicts `
          + `there being no breakdown to compare against`);
        out(`${dp.length} derived prices, 0 with a component_breakdown; all ${na.length} INV471/INV472 `
          + `verdicts are NOT_APPLICABLE — "3 not checked" on a clean invoice is this, twice, plus INV470`);
    });

    it('EXIT-7  the exceptions raised are UNCHANGED by the verdict recorder', async () => {
        // The recorder restructured every check site. This is the criterion
        // that says the restructure was additive: same exceptions, same
        // count, same gate. It fails the moment a note() edit changes which
        // branch raises.
        const d = await db();
        await runAll();
        const exc = await d.run(SELECT.from('fuelsphere.INVOICE_EXCEPTIONS').columns('check_code','severity'));
        const failed = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .columns('check_code').where({ status: 'FAILED' }));
        assert.strictEqual(failed.length, exc.length,
            `${failed.length} FAILED verdicts against ${exc.length} open exceptions. Every failure must `
          + `appear on both sides or the table and the list beside it contradict each other.`);

        const linked = await d.run(SELECT.from('fuelsphere.IDR_RULE_STATUS')
            .columns('count(*) as n').where({ status: 'FAILED', exception_ID: null }));
        assert.strictEqual(linked[0].n, 0,
            `${linked[0].n} FAILED verdict(s) point at no exception`);
        out(`${exc.length} exceptions, ${failed.length} FAILED verdicts, all linked`);
    });
});
