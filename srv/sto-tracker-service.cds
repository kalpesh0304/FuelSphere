/**
 * FuelSphere - STO Tracker Service
 *
 * "One place to follow each stock transport order (STO) raised for an uplift
 * from own storage: from fuel order to goods receipt and into-plane invoice."
 *
 * Service path: /odata/v4/sto-tracker
 *
 * ===========================================================================
 * READ-ONLY EXCEPT FOR THE LISTED ACTIONS, which is the specification's own
 * wording and is enforced here rather than left to the screen. Every tracker
 * field is derived from an order, a ticket or a mapping: a tracker row that
 * could be edited would be a second opinion about a document somebody else
 * owns, and the first time the two disagreed nobody would know which to
 * believe. The five things a user may change are actions, each of which
 * writes a change-log row naming them.
 *
 * THE CONFIGURATION IS EDITABLE, and that is not an exception to the above -
 * the thresholds and the notification rules are not derived from anything.
 * They are draft-enabled because they are maintained by hand.
 * ===========================================================================
 */

using { fuelsphere as db } from '../db/schema';
using { fuelsphere as trk } from '../db/sto-tracker';
using { fuelsphere as mt } from '../db/mapping-tables';
using { fuelsphere as dfl } from '../db/defuel';

@path: '/odata/v4/sto-tracker'
@requires: 'authenticated-user'
service StoTrackerService {

    // =======================================================================
    // THE TRACKER
    // =======================================================================

    /**
     * StoTrackers - one row per stock transport order item.
     *
     * @readonly AND THEN FIVE ACTIONS, rather than a draft-enabled entity
     * with field controls. A draft on a derived row is a copy that goes stale
     * the moment the underlying ticket is saved, and activating it would
     * write a reader's view of the world back over a derivation.
     *
     * ageHours AND amberHours ARE VIRTUAL, which is the one piece of this
     * entity that is NOT in the table. An age stored in a column is wrong one
     * second after it is written, and a filter on such a column would be
     * meaningless - so the specification's "age (hours since STO creation)"
     * is computed on every read instead. The consequence is honest and worth
     * knowing: you can sort the list by age, and you cannot filter on it,
     * because there is nothing in the database to filter.
     *
     * A VIRTUAL MUST ALWAYS BE SET. An unset virtual is dropped from the
     * OData response entirely and the client logs "invalid segment" against a
     * property its own metadata promised - so sto-tracker-service.js sets
     * both on every row, including to null.
     */
    @readonly
    entity StoTrackers as projection on trk.STO_TRACKER {
        *,
        virtual null as ageHours   : Decimal(10,2),
        virtual null as amberHours : Decimal(10,2),

        // WHICH RULE JUDGED THIS ROW. The thresholds are configurable per
        // carrier, so a reader looking at an amber light cannot assume which
        // numbers applied - and "Built-in default" is a materially different
        // answer from "Philippine Airlines domestic".
        virtual null as ruleName   : String(100),
        virtual null as ruleSource : String(12)      // CARRIER | DEFAULT | FALLBACK
    } actions {

        /**
         * Re-derive this row from the order, the ticket and the mappings.
         *
         * NEEDED BECAUSE THERE IS NO SCHEDULER. A row is derived when its
         * order or its ticket is written, so a threshold that falls due with
         * nothing being saved - six hours after on-blocks, at three in the
         * morning - does not move the light on its own.
         */
        action refresh() returns String;

        /**
         * Retry the S/4 posting behind this row.
         *
         * IT WILL REFUSE TODAY, AND THAT IS THE CORRECT BEHAVIOUR. There is
         * no STO/GI/GR integration to retry: the button that pretends
         * otherwise would report success against documents that do not exist.
         * The action says what is missing instead of inventing an outcome.
         */
        action retryPosting() returns String;

        /**
         * Record a revised STO quantity.
         *
         * NOT THE ORDER'S QUANTITY. The order holds what was PLANNED; this
         * holds what the stock transport order was committed for, and they
         * differ the moment anybody revises the STO in S/4. Overwriting the
         * order would make a real variance disappear.
         *
         * `reason` IS REQUIRED because the change log is the only record of
         * why a quantity moved, and "the quantity changed" is not a record.
         */
        action updateStoQuantity(quantity : Decimal(15,2), reason : String(500)) returns String;

        /** Mark the delivery complete, or take the mark off again. */
        action setDeliveryCompleted(completed : Boolean, note : String(500)) returns String;

        /**
         * Raise a notification against this row now, regardless of whether a
         * trigger fired. Logged like any other; nothing is delivered.
         */
        action notify(note : String(500)) returns String;

        /**
         * The S/4 URLs for this row's documents.
         *
         * A FUNCTION RETURNING LINKS, NOT A NAVIGATION. FuelSphere does not
         * know the S/4 Fiori launchpad host and must not guess one: it is
         * read from the FS_S4_UI_BASE parameter, and where that is unset this
         * returns nothing and says so rather than building a URL that opens a
         * browser error.
         */
        function openInS4() returns String;
    }

    /**
     * The timeline and the change log - one table, two sections.
     *
     * ORDERED BY seq, NOT BY event_at. Two events can land in the same
     * millisecond (a status change and the light change it caused) and which
     * came first still matters.
     */
    @readonly
    entity StoTrackerEvents as projection on trk.STO_TRACKER_EVENT;

    /** What was raised, to whom, and whether it went anywhere. */
    @readonly
    entity StoTrackerNotifications as projection on trk.STO_TRACKER_NOTIFICATION;

    // =======================================================================
    // KPIs
    // =======================================================================

    /**
     * StoTrackerKpis - the five figures the specified KPI header asks for,
     * as one row.
     *
     * COMPUTED IN A HANDLER, NOT AS AN AGGREGATE VIEW. The five buckets are
     * not five counts of one column - "variance out of tolerance" is a
     * comparison against a per-carrier threshold - so a GROUP BY cannot
     * produce them and an aggregate annotation would need a different
     * threshold per row.
     *
     * THE LIST REPORT ALSO GETS THEM AS TABS. Five SelectionVariants on the
     * list (see sto-tracker-annotations.cds) render as tabs with counts,
     * which is the mechanism that works without custom UI code; this entity
     * is for anything reading the figures programmatically - a tile, a
     * digest, a monitor.
     */
    // @cds.persistence.skip SO NO TABLE IS CREATED FOR IT. An entity
    // declared in a service without a projection is given a database table by
    // default, and this one has no rows to store: every figure is counted at
    // read time. A table here would be a cache nothing invalidates.
    @readonly
    @cds.persistence.skip
    entity StoTrackerKpis {
        key ID              : String(4);
            open_count      : Integer;
            gi_pending      : Integer;
            gr_pending      : Integer;
            variance_out    : Integer;
            invoice_pending : Integer;
            red_count       : Integer;
            amber_count     : Integer;
            total_tracked   : Integer;
            as_at           : Timestamp;
    }

    // =======================================================================
    // CONFIGURATION - the only thing here a user types into
    // =======================================================================

    /**
     * The traffic-light thresholds, per carrier.
     *
     * A ROW WITH NO CARRIER IS THE DEFAULT and a carrier row beats it -
     * specificity before priority, as srv/lib/parameter-store.js established.
     */
    @odata.draft.enabled
    @restrict: [
        { grant: ['READ'], to: ['authenticated-user'] },
        { grant: ['*'], to: ['MasterDataWrite', 'AdminAccess'] }
    ]
    entity StoTrackerRules as projection on trk.STO_TRACKER_RULE;

    /**
     * Which event tells whom, through which channel.
     *
     * NOTHING IS DELIVERED FROM ANY OF THESE TODAY - no mail destination, no
     * Work Zone channel, no Event Mesh binding exists in this system. The
     * rules decide what gets LOGGED, and each logged row says on its face
     * that it was not sent.
     */
    @odata.draft.enabled
    @restrict: [
        { grant: ['READ'], to: ['authenticated-user'] },
        { grant: ['*'], to: ['MasterDataWrite', 'AdminAccess'] }
    ]
    entity StoNotificationRules as projection on trk.STO_NOTIFICATION_RULE;

    // =======================================================================
    // UNBOUND
    // =======================================================================

    /**
     * Re-derive every bulk-supplied order.
     *
     * THIS IS THE JOB THERE IS NO SCHEDULER FOR. Exposed as an action so a
     * job, a button or a test can all reach the same code path - and so that
     * when a scheduler does arrive, it has something to call rather than a
     * private function to be re-implemented against.
     */
    action refreshAll(limit : Integer) returns String;

    // =======================================================================
    // VALUE HELPS
    // =======================================================================
    //
    // ALL OF THEM TOGETHER AT THE END, AND DELIBERATELY SO. An entity
    // declared between an annotation and the entity that annotation belongs
    // to CAPTURES IT - silently, and it still compiles. That happened twice
    // on 9 Dec 2026: two code lists inserted above `entity FuelOrders` took
    // its @odata.draft.enabled with them, and the failure surfaced as
    // `FuelOrders.drafts` being undefined in a handler several files away.
    // Keeping every list down here means no annotation above can be orphaned
    // by adding one.

    @readonly entity StoStatusCodes as projection on trk.STO_TRACKER_STATUS_CODE;
    @readonly entity StoTrafficLights as projection on trk.STO_TRAFFIC_LIGHT_CODE;

    /** Stations, for the filter bar and the "my stations only" variant. */
    @readonly entity Stations as projection on db.MASTER_AIRPORTS {
        ID, iata_code, airport_name, country_code
    };

    /** Carriers, for the per-carrier threshold rows. */
    @readonly entity Carriers as projection on mt.CARRIER_MASTER {
        carrier_code, carrier_name
    };

    /** The into-plane agents, for the agent filter. */
    @readonly entity IntoPlaneAgents as projection on db.MASTER_SUPPLIERS {
        ID, supplier_code, supplier_name, supplier_type
    } where supplier_type = 'INTO_PLANE';

    /**
     * The bulk tank farms an STO can be issued out of.
     *
     * BULK ONLY. A defuel holding tank and a temp tank are storage locations
     * too and neither can issue a stock transport order, so offering them in
     * this app's filter would invite a search that can only return nothing.
     *
     * READ FROM STORAGE_LOCATION, not from the tracker. Projecting the
     * distinct farms off the tracker would hide a farm nobody has uplifted
     * from yet - and a filter that cannot name a newly configured station is
     * a filter that hides exactly the rows somebody went looking for.
     */
    @readonly entity TankFarms as projection on dfl.STORAGE_LOCATION {
        ID, code, description, station_code, s4_plant_code, s4_storage_location,
        capacity_kg, is_active
    } where location_type = 'BULK';
}
