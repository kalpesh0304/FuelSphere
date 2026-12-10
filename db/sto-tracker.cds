namespace fuelsphere;

using { fuelsphere as db } from './schema';
using { fuelsphere as mt } from './mapping-tables';
using { cuid } from '@sap/cds/common';

// ===========================================================================
// STO TRACKER - following one stock transport order from fuel order to
//               goods receipt and into-plane invoice
// ===========================================================================
//
// Specified 9 Dec 2026: "One place to follow each stock transport order (STO)
// raised for an uplift from own storage: from fuel order to goods receipt and
// into-plane invoice. Flags STOs that are late, stuck, or show a quantity
// mismatch, and notifies the right person."
//
// ---------------------------------------------------------------------------
// WHY A TABLE AND NOT A VIEW, which was the first decision and the one the
// rest of this file follows from.
// ---------------------------------------------------------------------------
//
// Most of what the tracker shows IS derivable: a status that says GI posted is
// a statement about whether s4_gi_number is filled, and a view would always be
// current. Three things are not.
//
//   1. THE TRAFFIC LIGHT DEPENDS ON THE CLOCK. "No ticket within X hours after
//      on-blocks" is not a property of the data; it is a property of the data
//      AND the moment you ask. A view would need a portable now() - SQLite and
//      HANA disagree - and the specification asks for the light to be a FILTER
//      and a GROUPING, which a per-row computation in a handler cannot be.
//
//   2. SOME OF IT IS ENTERED, NOT DERIVED. Delivery completed, an STO quantity
//      a controller revised, the notification history, who retried what. A
//      view has nowhere to put any of it.
//
//   3. THE TIMELINE IS A HISTORY. "Status history with time and user" cannot
//      be recomputed from the current state - the whole point of it is the
//      states the row is no longer in.
//
// SO THE ROW IS DERIVED AND STORED, and `last_derived_at` is on the screen
// rather than hidden, because a stored derivation can be stale and a reader
// is entitled to know how stale. There is NO SCHEDULER in this system
// (CLAUDE.md section 2 says so), so the derivation runs when an order or a
// ticket is written and when somebody asks for it - which means a row can sit
// green past the hour it should have turned amber. That is a real limitation
// and it is why `refreshAll` exists as an action a job can call.
//
// AGE IS THE ONE FIGURE THAT IS NOT STORED. It is virtual, computed on read,
// because an age written into a column is wrong one second later and a filter
// on such a column would be meaningless. Hours since creation and hours in
// amber are read live; everything else is as at the last derivation.
//
// ---------------------------------------------------------------------------
// WHAT IS NOT FED, AND IS NOT PRETENDED TO BE
// ---------------------------------------------------------------------------
//
// THE STO, GI AND GR INTEGRATION DOES NOT EXIST. FuelSphere has the columns,
// the screens and a guard that refuses to raise a vendor purchase order for
// own fuel - it does not post a stock transport order, and nothing fills
// s4_sto_number. Every tracker row today therefore sits at PENDING_STO.
//
// PENDING_STO IS A TENTH STATUS THE SPECIFICATION DOES NOT LIST, and it is
// here deliberately. The specified model starts at "Created: STO created in
// S/4 from the fuel order"; with no integration, labelling these rows Created
// would assert a document that does not exist, in the one app whose entire
// job is to say which documents exist. A status that is honest about the gap
// is worth more than a status that matches a document on paper.
//
// UPDATED 10 Dec 2026: the into-plane rate now exists as
// MASTER_CONTRACTS.service_rate, and the into-plane accrual is computed from
// it once the goods receipt posts (accrual_basis CONTRACT_RATE). The royalty
// still has no rate source. The paragraph below is kept as written.
//
// THE ACCRUALS CANNOT BE COMPUTED, and `accrual_basis` says which of the
// reasons applies on each row rather than showing a blank that reads as zero.
// An into-plane accrual needs a rate on the into-plane handling contract line;
// a royalty accrual needs a royalty rate. Neither exists anywhere in this
// schema - `ComponentType.INTO_PLANE` is a component of a FUEL price formula
// on a supplier contract, which a self-supplied uplift has none of. The
// columns are here because the specification asks for them and because the
// day a rate arrives they are where it goes. They are null until then, and
// the basis column is how a reader tells "no rate configured" from "nothing
// accrued".

/**
 * The ten states, as rows.
 *
 * A code list and not only an enum, for the reason the uplift sources needed
 * one: an enum reaches OData as a plain string, Fiori gives a string a text
 * box, and the status FILTER on the list report is then something a user
 * types GI_POSTED into and misspells.
 */
entity STO_TRACKER_STATUS_CODE : db.AuditTrail {
    key code        : String(16);
        name        : String(60) @mandatory;
        description : String(300);
        sort        : Integer;
}

/**
 * Green, amber, red.
 *
 * `criticality` IS THE COLUMN FIORI READS, and it is not the same number as
 * the sort order: UI.Criticality is an enumeration where 1 is Negative,
 * 2 Critical and 3 Positive. Keeping it beside the code means the annotation
 * binds to a value from the data rather than to a hard-coded mapping that
 * would have to be kept in step by hand.
 */
entity STO_TRAFFIC_LIGHT_CODE : db.AuditTrail {
    key code        : String(6);
        name        : String(30) @mandatory;
        criticality : Integer;         // 1 Negative (red), 2 Critical (amber), 3 Positive (green)
        sort        : Integer;
}

/**
 * STO_TRACKER - one row per stock transport order item.
 *
 * KEYED ON THE ORDER, not on the STO number, and that is forced rather than
 * chosen: the STO number is empty on every row until the integration exists,
 * so a key built on it would collide on the first two rows. One STO per order
 * was confirmed with functional on 9 Dec 2026, which makes the order a safe
 * identity for the thing an STO number will eventually name.
 */
entity STO_TRACKER : cuid, db.AuditTrail {

    // ---- the fuel order this STO was raised for -------------------------
    order                  : Association to db.FUEL_ORDERS @mandatory;
    order_number           : String(25);

    // DENORMALISED ON PURPOSE, and the ledger does the same thing for the
    // same reason: the list report filters and sorts on nine of these, and a
    // sort through an association is a sort the database cannot index.
    sto_number             : String(10);
    sto_item               : String(5);
    sto_status_s4          : String(12);   // what S/4 last reported: CREATED | IN_PROGRESS | COMPLETED

    // ---- the flight ------------------------------------------------------
    flight                 : Association to db.FLIGHT_SCHEDULE;
    flight_number          : String(10);
    flight_date            : Date;
    sector                 : String(9);    // ORIGIN-DEST, as the list shows it
    tail_registration      : String(10);
    carrier_code           : String(3);
    aibt                   : DateTime;     // on-blocks. The clock the ticket SLA runs from

    // ---- where ----------------------------------------------------------
    station_code           : String(3);
    receiving_plant        : String(4);    // the station's plant, from STATION_PLANT_MAP
    supplying_plant        : String(4);    // the tank farm's plant, e.g. 3AUH
    supplying_storage_loc  : String(4);    // the storage location in it, e.g. TK01
    tank_farm_code         : String(20);   // the FuelSphere STORAGE_LOCATION code

    // WHY A SOURCE COLUMN FOR A BLANK. STATION_PLANT_MAP HAS ZERO ROWS in
    // this repository, so receiving_plant is null on every row - and a null
    // plant beside a filled one reads as a data error at that station rather
    // than as configuration nobody has done yet. The pattern is
    // conversion_source on the fuel order and apu_rate_source on the tail.
    plant_source           : String(24);   // STATION_PLANT_MAP | AIRPORT_MASTER | NONE

    // ---- who puts it in the wing ----------------------------------------
    //
    // A SELF-SUPPLIED STATION STILL HAS AN INTO-PLANE AGENT, and that is the
    // distinction the mapping apps draw: whose FUEL it is and who DRIVES THE
    // TRUCK are two independent questions. An airline-owned tank at a station
    // where a third party does the handling is the ordinary case, not a
    // corner one, and the agent is who the into-plane invoice comes from.
    into_plane_mode        : String(12);   // SUPPLIER | THIRD_PARTY | SELF
    into_plane_agent_name  : String(100);
    into_plane_agent_code  : String(20);
    into_plane_contract_no : String(20);
    into_plane_contract_line : String(10);

    // ---- quantities ------------------------------------------------------
    fo_quantity            : Decimal(15,2);  // the order's figure: the PLANNED STO quantity
    fo_uom                 : String(3);

    // THE STO's OWN QUANTITY, SEPARATE FROM THE ORDER'S. "Update STO
    // quantity" is one of the specified actions, and an STO revised in S/4
    // after the order was placed does not change the order - the order is
    // what was planned and the STO is what was committed. Defaulted from the
    // order so an untouched row shows one figure twice rather than a blank.
    sto_quantity           : Decimal(15,2);
    sto_quantity_source    : String(16);     // FUEL_ORDER | REVISED

    actual_quantity        : Decimal(15,2);  // what the ticket says was uplifted
    actual_uom             : String(3);
    variance_qty           : Decimal(15,2);  // actual - sto
    variance_pct           : Decimal(8,3);

    // ---- the documents ---------------------------------------------------
    ticket                 : Association to db.FUEL_TICKETS;
    ticket_number          : String(50);

    gi_number              : String(10);   // goods issue, mvt 351
    gi_year                : String(4);
    gi_date                : Date;

    gr_number              : String(10);   // goods receipt, mvt 101, as expense
    gr_year                : String(4);
    gr_date                : Date;
    gr_accounting_doc      : String(10);

    // ---- the money -------------------------------------------------------
    //
    // NULL ON EVERY ROW, AND accrual_basis SAYS WHY. See the head of this
    // file: there is no into-plane rate and no royalty rate in this schema to
    // compute either figure from, and a zero here would read as an uplift
    // that cost nothing to put in the wing.
    into_plane_accrual     : Decimal(15,2);
    royalty_accrual        : Decimal(15,2);
    accrual_currency       : String(3);
    accrual_basis          : String(24);   // NO_RATE_SOURCE | CONTRACT_RATE | MANUAL

    into_plane_invoice_no  : String(20);
    into_plane_invoice_status : String(16);
    royalty_invoice_no     : String(20);

    // ---- state -----------------------------------------------------------
    status                 : String(16);   // STO_TRACKER_STATUS_CODE
    traffic_light          : String(6);    // GREEN | AMBER | RED
    criticality            : Integer;      // the UI.Criticality value for the light

    // WHY IT IS THAT COLOUR, IN WORDS, and it is as important as the colour.
    // A red light with no reason is a row somebody has to reconstruct the
    // rule for; the rules are configurable per carrier, so the reader cannot
    // even assume which threshold applied.
    traffic_light_reason   : String(300);

    // The S/4 message from the failed posting, kept verbatim. "Error: S/4
    // posting failed (message kept)" - and kept means not summarised.
    error_message          : String(1000);

    delivery_completed     : Boolean default false;
    delivery_completed_at  : Timestamp;
    delivery_completed_by  : String(100);

    // ---- THE FIVE KPI BUCKETS, AS FLAGS ---------------------------------
    //
    // WHY FLAGS AND NOT FILTERS. The specified KPI header is five counts, and
    // the list report shows the same five as tabs. Each bucket is a CONDITION
    // - "a goods issue posted and no goods receipt against it", "a variance
    // outside this carrier's tolerance" - and an OData filter cannot express
    // either: the first needs a null comparison a SelectionVariant has no
    // syntax for, and the second compares two columns against a threshold
    // that differs per row.
    //
    // THE DECIDING REASON IS THAT THE TAB AND THE KPI MUST AGREE. Written as
    // two expressions - one in a filter, one in a handler - a tab headed "GR
    // pending 14" opens onto eleven rows the first time either definition is
    // touched, and nobody can tell which of the two is wrong. Derived once
    // into a column, both read the same answer.
    is_open                : Boolean default true;
    gi_pending             : Boolean default false;
    gr_pending             : Boolean default false;
    variance_out           : Boolean default false;
    invoice_pending        : Boolean default false;

    sto_created_at         : Timestamp;    // when the STO was raised, for the age
    amber_since            : Timestamp;    // when it first went amber, for the "amber > X hours" rule
    last_derived_at        : Timestamp;    // how stale this row is. ON THE SCREEN
    last_notified_at       : Timestamp;
    notification_count     : Integer default 0;

    // ---- STO details the object page shows ------------------------------
    material               : String(40);   // the S/4 material, from the product master
    account_assignment     : String(1);    // K, as the specification names it

    // READ FROM COST_CENTER_MAPPING, WHICH ALREADY EXISTS AND WAS READ BY
    // NOTHING. Five effective-dated rows keyed on the airport, with a company
    // code, a profit centre and a priority - exactly the cost object an STO
    // line consumed against a cost centre needs, and the tracker is the first
    // consumer of it. Resolved by station and date; blank where the station is
    // not mapped, which is a configuration fact and not a derivation failure.
    //
    // A COST CENTRE IS NOT A GL ACCOUNT. FuelSphere determines no account
    // anywhere and this is not an exception to that: the account is S/4's,
    // derived from the material and the movement type. This is the cost
    // object the expense is charged to, read from a mapping a controller
    // maintains.
    cost_centre            : String(20);
    cost_centre_name       : String(100);
    company_code           : String(4);
    profit_centre          : String(20);
    over_delivery_pct      : Decimal(5,2); // the tolerance that applied to THIS row

    events                 : Association to many STO_TRACKER_EVENT
                                 on events.tracker = $self;
    notifications          : Association to many STO_TRACKER_NOTIFICATION
                                 on notifications.tracker = $self;
}

/**
 * The timeline AND the change log, in one table.
 *
 * THE SPECIFICATION ASKS FOR BOTH as separate sections - "Timeline: status
 * history with time and user/system" and "Change log: quantity updates,
 * delivery completed, retries, with user and time" - and they are one list
 * filtered two ways. Two tables would mean two appenders, two orderings and
 * two chances for an event to land in the wrong one; the sections are
 * separated by event_type in the annotations instead.
 *
 * APPEND-ONLY. Nothing updates or deletes a row here, which is what makes it
 * evidence rather than a cache of the current state.
 */
entity STO_TRACKER_EVENT : cuid, db.AuditTrail {
    tracker      : Association to STO_TRACKER @mandatory;

    // NOT A TIMESTAMP ORDERING. Two events can land in the same millisecond -
    // a status change and the light change it causes - and which came first
    // still matters. S4_POSTING_ATTEMPTS.attempt_no exists for this reason.
    seq          : Integer;
    event_at     : Timestamp;

    //   STATUS      the tracker status changed
    //   LIGHT       the traffic light changed
    //   QTY_UPDATE  somebody revised the STO quantity
    //   DELIVERY    delivery completed was set or cleared
    //   RETRY       a posting retry was asked for
    //   NOTIFIED    a notification was raised against this row
    //   DERIVED     the row was re-derived with no visible change
    event_type   : String(12);

    from_value   : String(60);
    to_value     : String(60);

    // THE USER, OR 'SYSTEM'. A derivation triggered by a ticket save is the
    // system's doing even though a person caused it, and a reader auditing
    // "who set delivery completed" must not be shown the name of whoever
    // happened to save a ticket that re-derived the row.
    actor        : String(100);
    detail       : String(500);
}

/**
 * What was sent, to whom, and whether it went.
 *
 * NOTHING ACTUALLY SENDS. FuelSphere has no mail destination, no Work Zone
 * notification channel and no Event Mesh binding, so every row lands QUEUED
 * with a detail saying which channel was not configured. The log is real and
 * the delivery is not, and that distinction is written into the data rather
 * than left for someone to discover when a red STO goes unnoticed.
 */
entity STO_TRACKER_NOTIFICATION : cuid, db.AuditTrail {
    tracker        : Association to STO_TRACKER @mandatory;
    rule_code      : String(30);
    triggered_at   : Timestamp;
    channel        : String(20);    // EMAIL | FIORI | EVENT_MESH
    recipients     : String(500);
    subject        : String(200);
    body           : String(2000);

    outcome        : String(12);    // QUEUED | SENT | SUPPRESSED | FAILED
    outcome_detail : String(500);
}

/**
 * STO_TRACKER_RULE - the thresholds, per carrier.
 *
 * "Traffic light rules (configurable per carrier)". A row with no carrier is
 * the DEFAULT, and a carrier-specific row beats it - specificity before
 * priority, which is the rule srv/lib/parameter-store.js already applies and
 * which this resolver follows rather than inventing a second convention.
 *
 * ONE ROW CARRIES ALL FIVE THRESHOLDS rather than five parameter rows,
 * because they are read together on every single derivation and a carrier
 * configured half-way is a worse state than one configured not at all.
 */
entity STO_TRACKER_RULE : cuid, db.ActiveStatus, db.AuditTrail {
    carrier                : Association to mt.CARRIER_MASTER;
    carrier_code           : String(3);        // null = every carrier
    rule_name              : String(100) @mandatory;

    // AMBER beyond this, RED beyond over_delivery_tolerance_pct. Two numbers
    // and not one: a variance outside what the contract allows is a
    // conversation, a variance outside what S/4 will accept on the STO is a
    // document that will not post.
    variance_tolerance_pct : Decimal(5,2);
    over_delivery_pct      : Decimal(5,2);

    ticket_due_hours       : Integer;   // amber: no ticket this long after on-blocks
    gr_due_hours           : Integer;   // amber: GI posted, GR not posted within this
    invoice_open_days      : Integer;   // amber: into-plane invoice open longer than this
    amber_escalate_hours   : Integer;   // notify: amber for longer than this

    valid_from             : Date;
    valid_to               : Date;
    notes                  : String(500);
}

/**
 * STO_NOTIFICATION_RULE - which event tells whom, and how.
 *
 * "Settings: rule on/off, threshold, recipients, quiet hours, daily digest
 * option." Each of those is a column here; nothing in this table is
 * hard-coded in the handler, including the trigger set, because a trigger
 * nobody can switch off is a trigger that gets switched off in code.
 */
entity STO_NOTIFICATION_RULE : cuid, db.ActiveStatus, db.AuditTrail {
    //   ERROR        status went to Error
    //   RED          the light turned red
    //   AMBER_AGED   amber for longer than the threshold
    //   PERIOD_END   open items at period end
    rule_code        : String(30) @mandatory;
    rule_name        : String(100) @mandatory;

    // null = every station. The specification asks for recipients "by station
    // and role", and a station coordinator at MNL must not be told about a
    // red STO at BOS.
    station_code     : String(3);
    threshold_hours  : Integer;

    channel          : String(20);    // EMAIL | FIORI | EVENT_MESH
    recipient_role   : String(40);    // the XSUAA role collection to notify
    recipient_emails : String(500);   // semicolon separated, where a role is not enough

    // SUPPRESSED, NOT DROPPED. A notification raised inside quiet hours is
    // logged with outcome SUPPRESSED so the morning reader can see that the
    // system knew at 03:00 and chose to wait.
    quiet_hours_from : Time;
    quiet_hours_to   : Time;
    daily_digest     : Boolean default false;

    notes            : String(500);
}
