/**
 * FuelSphere - Fuel Order Service (FDD-04)
 *
 * Manages the complete fuel ordering lifecycle:
 * - Fuel order creation and management
 * - ePOD (Electronic Proof of Delivery) processing
 * - Fuel ticket management
 * - S/4HANA PO/GR integration triggers
 *
 * Key Innovation: ePOD-triggered PO/GR creation
 * - Purchase Orders and Goods Receipts are created in S/4HANA
 *   only after dual digital signatures are captured on ePOD
 *
 * Service Path: /odata/v4/orders
 */

using { fuelsphere as db } from '../db/schema';
// Planned / Supplementary, and the order_category it fills - db/order-category.cds.
using { fuelsphere as cat } from '../db/order-category';
using { fuelsphere as dfl } from '../db/defuel';

@path: '/odata/v4/orders'
@impl: './order-service.js'
service FuelOrderService {

    // ========================================================================
    // CORE ENTITIES - Fuel Orders
    // ========================================================================

    /**
     * FuelOrders - Main fuel order entity
     * Draft-enabled for save-as-draft functionality
     *
     * Access:
     * - Station Coordinator: Create/Edit for own stations
     * - Operations Manager: Full access
     * - Finance Controller: Read-only
     */
    @odata.draft.enabled
    // FuelOrderService exposes FUEL_ORDERS twice - here and as
    // CrewReviewQueue - so CAP cannot pick a target for the new
    // FlightSchedule:orders association on its own. This is the canonical
    // projection; the queue is a filtered view for one role.
    @cds.redirection.target
    entity FuelOrders as projection on db.FUEL_ORDERS {
        *,
        flight      : redirected to FlightSchedule,
        flight.flight_number as flight_number,  // denormalized for cross-app nav filtering (flight-overview)
        airport     : redirected to Airports,
        supplier    : redirected to Suppliers,
        contract    : redirected to Contracts,
        product     : redirected to Products,
        uom         : redirected to UnitsOfMeasure,
        deliveries  : redirected to FuelDeliveries,
        tickets     : redirected to FuelTickets,
        // Virtual elements for UI criticality coloring
        virtual null as statusCriticality   : Integer,
        virtual null as priorityCriticality : Integer,
        virtual null as canSubmit           : Boolean @UI.Hidden,

        // ---- WHO FUELS THIS ORDER, READ FROM THE MAPPINGS, 9 Dec 2026 ---
        //
        // ASKED FOR IN THESE WORDS: "in tab station and supplier - it should
        // have additional fields into-plane agent details based on the
        // mapping apps data".
        //
        // VIRTUAL, NOT STORED, and that is the whole design. Copying the
        // agent onto the order at creation would freeze an arrangement that
        // the mapping apps go on maintaining: change the agent at a station
        // and every open order would still name the old one, with no way to
        // tell a stale copy from a deliberate override. These read through
        // resolveDesignation at READ time - THE SAME RESOLUTION the posting
        // and the ticket screen use - so all three name one agent or none.
        virtual null as intoPlaneMode         : String(12),
        virtual null as intoPlaneAgentName    : String(100),
        virtual null as intoPlaneAgentCode    : String(20),
        virtual null as intoPlaneContractNo   : String(40),
        virtual null as intoPlaneContractLine : String(5),

        // WHAT THE MAPPINGS SAY THE SUPPLY SOURCE SHOULD BE, beside what
        // this order actually says. fuel_supply_source is the user's choice
        // and is stored; this is the mapping's answer, and showing both is
        // how somebody sees that an order was raised against a supplier at a
        // station configured to supply itself. Neither corrects the other.
        virtual null as mappedSupplyMode      : String(8),
        virtual null as mappedFuelSupplier    : String(100),

        // ---- WHAT SELF-SUPPLY CLOSES ON THIS SCREEN ---------------------
        //
        // 1 ReadOnly, 3 Optional. A virtual integer rather than a static
        // @Common.FieldControl: #ReadOnly, because supplier and contract both
        // carry a value help and Fiori renders the F4 on a statically
        // read-only field and then refuses to open it. Same mechanism as
        // densityFieldControl below in this file.
        virtual null as supplyFieldControl    : Integer @UI.Hidden
    } actions {
        /**
         * Capture a supplier's fuel ticket against THIS order.
         *
         * BOUND, AND ON THE PAGE A CLERK ACTUALLY OPENS. `fuelorders` binds
         * /odata/v4/orders/ and opens FuelOrders, so this is the projection a
         * reader of an order is on - the convention in section 13, applied
         * rather than rediscovered.
         *
         * FROM THE ORDER ONLY, AND THAT IS THE DESIGN RATHER THAN A
         * LIMITATION. A ticket raised from a FLIGHT would have to choose among
         * the flight's orders, and a to-one over a condition matching many is
         * D44 exactly - the defect a whole package went into removing. From
         * the order there is nothing to choose: the station, supplier, flight
         * and tail all follow from it.
         *
         * IT DELEGATES AND WRITES NOTHING. TicketService owns ticket capture;
         * this sends captureTicketForOrder with the order from the binding
         * context, so the INSERT happens once, through the service whose
         * before-CREATE hooks derive the measurement, the mass, the tail and
         * the internal number.
         *
         * NO GATE - A1. Unlike `submit` above, which refuses on a status
         * guard, and unlike order creation, which refuses on MDM402: the fuel
         * is in the tanks by the time a ticket exists, and refusing it puts
         * the uplift outside the system.
         */
        action createFuelTicket(
            ticketNumber       : String(50) @mandatory,
            quantity           : Decimal(12,2) @mandatory,
            deliveryTimestamp  : DateTime @mandatory,
            meterStart         : Decimal(12,2),
            meterEnd           : Decimal(12,2),
            densityValue       : Decimal(8,4),
            densityUom         : String(10),
            densityTempC       : Decimal(5,2),
            uomCode            : String(3),
            densityBasis       : String(10),
            vehicleId          : String(50),
            meterSerial        : String(50),
            supplierTicketRef  : String(50)
        ) returns FuelTickets;

        /**
         * Submit order to supplier
         * Transitions: Draft → Submitted
         * Triggers supplier dispatch via SAP CPI
         */
        @cds.odata.bindingparameter.name: '_it'
        @Common.SideEffects: { TargetProperties: ['_it/status', '_it/canSubmit'] }
        @Core.OperationAvailable: _it.canSubmit
        @Common.IsActionCritical: true
        action submit() returns FuelOrders;

        /**
         * Confirm order received by supplier
         * Transitions: Submitted → Confirmed
         */
        action confirm() returns FuelOrders;

        /**
         * Mark order as in progress (delivery started)
         * Transitions: Confirmed → InProgress
         */
        action startDelivery() returns FuelOrders;

        /**
         * Complete order
         * Transitions: Delivered → Completed
         */
        action complete() returns FuelOrders;

        /**
         * Cancel order
         * Transitions: Draft/Submitted/Confirmed → Cancelled
         * Requires reason for non-draft orders
         */
        action cancel(reason: String) returns FuelOrders;

        /**
         * Cockpit crew review of fuel quantity (Step 4 of 7-step journey)
         * Captain confirms or adjusts dispatch quantity before refueling
         */
        // NO @Common.Label HERE, AND IT WAS TRIED. Fiori elements takes BOTH
        // the dialog title and its confirm button from the Label on the
        // UI.DataFieldForAction that opened it, and ignores the action's own
        // label entirely - measured on the deployed dialog, 5 Oct 2026, where
        // both still read "Crew Review" with this set to something else. The
        // two texts cannot be split by annotation; it takes a custom dialog.
        action crewReview(
            @title: 'Captain'
            @Common.FieldControl: #Mandatory
            captainName      : String,

            // THE QUANTITY THE CAPTAIN WANTS, in kilograms. Left blank it
            // means "as ordered" and the review records CONFIRMED.
            @title: 'Adjusted Quantity (kg)'
            adjustedQuantity : Decimal,

            @title: 'Reason for Adjustment'
            adjustmentReason : String,

            @title: 'Crew Notes'
            notes            : String
        ) returns FuelOrders;

        /**
         * Calculate pricing from CPE
         * Returns unit price based on contract, product, and date
         */
        function calculatePrice() returns PricingResult;
    };

    // ========================================================================
    // THE EVIDENCE LAYER - WP-31
    // ========================================================================

    /**
     * SourceDocuments - the image behind an extracted value.
     *
     * Exposed here because FuelOrderService owns the delivery and the ticket,
     * which cite most of them. Reached through the citing field - the entity
     * holds no link back to its subject, by design.
     */
    entity SourceDocuments as projection on db.SOURCE_DOCUMENTS;

    // ========================================================================
    // EPOD (Electronic Proof of Delivery)
    // ========================================================================

    /**
     * FuelDeliveries - ePOD records
     *
     * Key Feature: Dual digital signatures trigger PO/GR creation
     * - pilotSignature + groundCrewSignature → captureSignatures action
     * - This automatically creates PO and GR in S/4HANA
     */
    entity FuelDeliveries as projection on db.FUEL_DELIVERIES {
        *,
        order : redirected to FuelOrders,
        flight : redirected to FlightSchedule,
        // COALESCED, not read through `order` alone: a delivery captured
        // against a flight directly carries no order (B2), and reading only
        // order.flight left the flight blank on exactly those rows. The
        // order's flight stays the fallback so every delivery seeded before
        // FUEL_DELIVERIES.flight existed still resolves one.
        coalesce(flight.flight_number, order.flight.flight_number) as flight_number : String(10),
        // Same coalesce, same reasons - see flight_number directly above.
        coalesce(flight.flight_date, order.flight.flight_date) as flight_date : Date,
        virtual null as statusCriticality   : Integer,
        virtual null as varianceCriticality : Integer
    } actions {
        /**
         * Capture dual digital signatures
         * Triggers S/4HANA PO and GR creation
         * Updates parent order status to Delivered
         */
        action captureSignatures(
            pilotName           : String,
            pilotSignature      : LargeBinary,
            groundCrewName      : String,
            groundCrewSignature : LargeBinary,
            signatureLocation   : String
        ) returns SignatureResult;

        /**
         * Verify delivery quantities
         * Calculates variance and sets flag if > 5%
         */
        action verifyQuantity() returns FuelDeliveries;

        /**
         * Dispute delivery
         * Transitions: Pending/Verified → Disputed
         */
        action dispute(reason: String) returns FuelDeliveries;

        /**
         * Calculate temperature-corrected quantity (FDD-05)
         * Corrects volume to 15°C reference temperature per ASTM D1250
         * Formula: Corrected = Measured × [1 - α × (T - 15)]
         * where α = 0.00099 for Jet A/A-1
         */
        action calculateTemperatureCorrection() returns TemperatureCorrectionResult;

        /**
         * Validate delivery data per FDD-05 rules
         * - VAL-EPD-001: Quantity > 0 and <= ordered + 5%
         * - VAL-EPD-003: Temperature between -40°C and +50°C
         * - VAL-EPD-004: Density between 0.775 and 0.840 kg/L
         */
        action validateDelivery() returns DeliveryValidationResult;

        /**
         * WP-17 - recompute the FOB reconciliation for this delivery.
         *
         * The gauge readings typically arrive AFTER the tickets, so the
         * automatic triggers on ticket writes cannot be the only entry point.
         * This is also the re-run for an operator who has corrected a reading.
         */


        /**
         * WP-34 - reconstruct the gauge uplift where the readings do not exist.
         *
         * Neither fob_before_kg nor fob_after_kg is a standard ACARS report.
         * Where the refuelling-panel downlink is not configured, this derives
         * the uplift from the arrival reading, the OUT reading and the ground
         * APU burn between them, and stamps fob_source ACARS_DERIVED so the
         * reconciliation holds it to the derived threshold rather than the
         * measured one.
         *
         * REFUSES rather than approximates. No APU figure means no derivation
         * - 01-TARGET-SCHEMA section 5 marks unadjusted IN/OUT NOT OFFERED.
         */
        action deriveGaugeReadings() returns GaugeDerivationResult;
    };

    // ========================================================================
    // FUEL TICKETS
    // ========================================================================

    /**
     * FuelTickets - Individual fuel ticket records
     *
     * Multiple tickets may be associated with a single order/delivery
     */
    entity FuelTickets as projection on db.FUEL_TICKETS {
        *,
        order    : redirected to FuelOrders,
        flight   : redirected to FlightSchedule,
        delivery : redirected to FuelDeliveries,
        // Mirrors TicketService.FuelTickets - see the note there.
        coalesce(flight.flight_date, order.flight.flight_date) as flight_date : Date,
        // Mirrors TicketService.FuelTickets - density is mandatory on a
        // volume ticket on this screen too.
        virtual null as densityFieldControl : Integer @UI.Hidden
    } actions {
        /**
         * Attach ticket to delivery
         */
        action attachToDelivery(deliveryId: UUID) returns FuelTickets;

        /**
         * Verify ticket
         */
        action verify() returns FuelTickets;
    };

    // ========================================================================
    // FLIGHT SCHEDULE (Read from Master Data)
    // ========================================================================

    /**
     * FlightSchedule - Read-only access to flight schedule
     * Used for linking orders to specific flights
     */
    @readonly
    // D44. `fuel_order` is NOT exposed. It is a to-one over a one-to-many
    // condition on the database entity - `on fuel_order.flight = $self` can
    // match several rows and returns one arbitrarily - so a service that
    // offers it invites the next reader to treat an arbitrary order as the
    // order. `orders` is the complete set and is exposed in its place.
    //
    // The declaration stays in db/schema.cds, commented at the site.
    entity FlightSchedule as projection on db.FLIGHT_SCHEDULE {
        *,
        aircraft    : redirected to Aircraft,
        origin      : redirected to Airports,
        destination : redirected to Airports
    } excluding { fuel_order }
    actions {
        /**
         * Raise a fuel order for THIS flight.
         *
         * BOUND, AND THAT IS THE WHOLE POINT. The unbound
         * createOrderFromFlight takes a flightId, which on a screen means a
         * person types or picks the flight - and the flight number, the date
         * and the station are all things this page already knows and any of
         * which they can get wrong.
         *
         * Bound, the flight is the binding context. Nothing about WHERE and
         * WHEN is typed; what is typed is only what a person knows and the
         * system does not.
         *
         * It goes on the DISPATCH PLAN section rather than the order list,
         * because the plan is what the order answers: the quantity defaults
         * from the plan's required uplift and the variance reason is measured
         * against it.
         */
        action createFuelOrder(
            // TYPED — only a person knows these
            // @mandatory REMOVED - see planning-service.cds for the measurement.
            // Its removal explained nothing (the cause was the entity, not the
            // annotation) and it stays off because EPD451 in
            // createOrderFromFlight covers strictly more: both bound
            // declarations AND the unbound door, which never had one. Putting
            // it back would be a second enforcement of a subset. Kept
            // identical to Planning's on purpose: one signature, diverging
            // copies invite a later "fix".
            orderedQuantity        : Decimal(12,2),
            uomCode                : String(3),
            orderType              : String(20),

            // DEFAULTED FROM THE DESIGNATION, OVERRIDABLE
            supplierId             : UUID,
            contractId             : UUID,
            intoPlaneAgentId       : UUID,
            intoPlaneContractId    : UUID,

            // CONDITIONAL
            parentOrderId          : UUID,
            tankeringSectors       : Integer,

            // Required only where the plan carries a figure AND the quantity
            // differs from it. Three states, and the third has no field —
            // see db/order-plan-variance.cds.
            quantityVarianceReason : String(500),

            unitPrice              : Decimal(15,4),
            currencyCode           : String(3),
            notes                  : String(1000)
        ) returns FuelOrders;
    };

    // ========================================================================
    // FLIGHT DISPATCH (Dispatch Data from External Systems)
    // ========================================================================

    /**
     * FlightDispatches - Dispatch data from external systems
     * Matched to flight schedule by flight_number + flight_date
     * Updates FUEL_ORDERS.dispatch_fuel_order_id on upload
     */
    entity FlightDispatches as projection on db.FLIGHT_DISPATCH {
        *,
        flight_schedule : redirected to FlightSchedule,
        fuel_order      : redirected to FuelOrders
    };

    // ========================================================================
    // FLIGHT CYCLE EVENTS (D-0 Operations Tracking)
    // ========================================================================

    /**
     * FlightCycleEvents - Real-time flight turnaround events
     * Landing → Taxi In → Chocks On → Refueling → Chocks Off → Taxi Out → Takeoff → Airborne
     */
    entity FlightCycleEvents as projection on db.FLIGHT_CYCLE_EVENTS {
        *,
        flight     : redirected to FlightSchedule,
        fuel_order : redirected to FuelOrders
    };

    // ========================================================================
    // CREW REVIEW QUEUE (Step 4 - Cockpit Crew Work Queue)
    // ========================================================================

    /**
     * CrewReviewQueue - Fuel orders pending cockpit crew review
     * Shows orders that have dispatch data but crew hasn't reviewed yet
     */
    @readonly
    entity CrewReviewQueue as select from db.FUEL_ORDERS {
        *,
        flight : redirected to FlightSchedule
    } where status = 'Confirmed'
      and (crew_review_status is null or crew_review_status = 'PENDING');

    // ========================================================================
    // REFERENCE DATA (Read-only from Master Data)
    // ========================================================================

    // ---- WHY THESE TWO SIT DOWN HERE, 9 Dec 2026 -----------------------
    //
    // THEY WERE FIRST PUT ABOVE FuelOrders AND THAT BROKE DRAFTS, silently.
    // An entity declaration between an annotation and its entity CAPTURES
    // THAT ANNOTATION: @odata.draft.enabled and @cds.redirection.target both
    // belonged to FuelOrders, the first inserted entity swallowed them, and
    // FuelOrders lost draft support altogether. Nothing in the model said so
    // - it compiled - and the failure surfaced as FuelOrders.drafts being
    // undefined when srv/order-service.js registered a handler on it.
    //
    // Value helps belong with the other value helps anyway. The lesson is the
    // general one: never introduce a declaration between an annotation and
    // the thing it annotates.

    // ---- THE TWO SELF-SUPPLY CODE LISTS, 9 Dec 2026 --------------------
    //
    // A CDS ENUM REACHES OData AS A PLAIN STRING and Fiori gives a string a
    // text box, so the field offering a choice of two would be one somebody
    // typed SUPPLIER into. A dropdown needs a COLLECTION to read, which is
    // what these are. The enum stays the contract the service validates
    // against; these are the lists the screens offer.
    //
    // THE SAME LIST THE TICKET USES for uplift_source - not a parallel one.
    // The order says what it intends to draw on and the ticket says what it
    // drew on, and those two have to be comparable without translating one
    // vocabulary into the other.
    @readonly
    entity UpliftSources as projection on dfl.UPLIFT_SOURCE_CODE;

    // READ-ONLY FIELD, AND STILL A LIST. sto_status is filled by S/4 and
    // never typed, so no entry help is wanted - but the orders list has to be
    // FILTERABLE by it, and a filter on a plain string is a text box somebody
    // types CREATED into and gets an empty result from.
    @readonly
    entity StoStatuses as projection on dfl.STO_STATUS_CODE;

    @readonly
    entity Airports as projection on db.MASTER_AIRPORTS {
        *,
        country : redirected to Countries,
        plant   : redirected to Plants
    };

    @readonly
    entity Suppliers as projection on db.MASTER_SUPPLIERS {
        *,
        country : redirected to Countries
    };

    @readonly
    entity Contracts as projection on db.MASTER_CONTRACTS {
        *,
        supplier : redirected to Suppliers,
        currency : redirected to Currencies
    };

    @readonly
    entity Products as projection on db.MASTER_PRODUCTS {
        *,
        uom : redirected to UnitsOfMeasure
    };

    @readonly
    entity Aircraft as projection on db.AIRCRAFT_MASTER {
        *,
        manufacturer : redirected to Manufacturers
    };

    // ========================================================================
    // The aircraft REGISTER - the individual tail, not the type.
    //
    // WP-07B put `tail` on five entities across two services and neither
    // service exposed the target, so the association resolved to nothing a
    // user could open: a flight named its registration and offered no way to
    // reach it. Five of the ten off-service associations found in the survey
    // were this one link.
    //
    // @readonly deliberately. This service consumes the register; it does not
    // maintain it. MasterDataService owns the writes.
    // ========================================================================
    @readonly
    entity AircraftRegistrations as projection on db.AIRCRAFT_REGISTRATIONS {
        *,
        aircraft_type : redirected to Aircraft
    };

    @readonly
    entity Manufacturers as projection on db.MANUFACTURE;

    @readonly
    entity Countries as projection on db.T005_COUNTRY;

    @readonly
    entity Currencies as projection on db.CURRENCY_MASTER;

    @readonly
    entity Plants as projection on db.T001W_PLANT;

    @readonly
    entity UnitsOfMeasure as projection on db.UNIT_OF_MEASURE;

    // Planned or Supplementary - the picker behind FuelOrders.order_category.
    @readonly
    entity OrderCategories as projection on cat.ORDER_CATEGORY;

    // ========================================================================
    // SERVICE-LEVEL VIEWS
    // ========================================================================
    @readonly
    view StationLookup as select from db.CONTRACT_LOCATIONS as Loc
    left join db.MASTER_AIRPORTS as Air on Loc.airport.ID = Air.ID
    left join db.MASTER_CONTRACTS as Con on Loc.contract.ID = Con.ID
    left join db.MASTER_SUPPLIERS as Sup on Con.supplier.ID = Sup.ID
    left join db.CONTRACT_PRODUCTS as ConProd on ConProd.contract.ID = Con.ID
    left join db.MASTER_PRODUCTS as Prod on ConProd.product.ID = Prod.ID
    // THE CARRIER, from the station map's contract line (27 Oct 2026). A
    // contract has no carrier of its own, so once a second airline traded at
    // a station (TAP at YYZ beside Air Canada) the value help offered an
    // order both airlines' contracts. STATION_SUPPLIER_MAP names carrier,
    // station and contract together, and each contract location measured to
    // at most ONE carrier, so this adds a column and never a row. A location
    // no map row names reads a null carrier and stays offered to every order
    // (the PR baseline stations have no map).
    left join db.STATION_SUPPLIER_MAP as Map on Map.contract.ID = Con.ID
                                         and Map.airport.ID = Loc.airport.ID
    {
        key Air.iata_code as station_code, // User picks this
        key Prod.ID       as product_ID  @UI.Hidden,
        key Con.ID        as contract_ID @UI.Hidden,  // Pushes to FuelOrders.contract_ID
        Air.ID            as airport_ID  @UI.Hidden,   // Pushes to FuelOrders.airport_ID
        Sup.ID            as supplier_ID @UI.Hidden,  // Pushes to FuelOrders.supplier_ID       
        Map.carrier.carrier_code as carrier_code @UI.Hidden,  // Filtered by FuelOrders.carrier_code
        Air.airport_name     @(title: 'Airport'),
        Sup.supplier_name   @(title: 'Supplier'),
        Sup.supplier_type,
        Con.contract_number @(title: 'Contract'),
        Prod.product_name   @(title: 'Product'),
        Prod.specification 
    };

    // ========================================================================
    // SERVICE-LEVEL ACTIONS
    // ========================================================================

    /**
     * Create fuel order from a flight schedule record
     * Auto-populates station, flight reference, and requested date
     */
    action createOrderFromFlight(
        flightId        : UUID,
        supplierId      : UUID,
        contractId      : UUID,
        productId       : UUID,
        orderedQuantity : Decimal(12,2),
        orderedQuantityKg : Decimal(12,2),   // WP-11: plan mass; converted to order volume when supplied
        unitPrice       : Decimal(15,4),
        currencyCode    : String(3),
        priority        : String(10),
        notes           : String(1000),

        // ====================================================================
        // MANUAL ORDER CREATION — START FROM THE FLIGHT, NOT FROM THE ORDER
        // LIST.
        //
        // The flight already knows its number, date, station and plan. A
        // create form on the order list asks a person to type all four, and
        // any of them can be got wrong. Everything below is either typed
        // because only a person knows it, defaulted from the designation, or
        // derived from the flight.
        //
        // TYPED (3): orderedQuantity, uomCode, orderType
        // DEFAULTED, OVERRIDABLE (4): supplier, supplier contract,
        //   into-plane agent, into-plane contract — all from the designation
        // DERIVED, NEVER ENTERED: flight, dispatch plan, station, order date,
        //   conversion density, ordered_quantity_kg
        // ====================================================================

        uomCode         : String(3),      // typed; defaults from the contract
        orderType       : String(20),     // ORIGINAL | AMENDMENT | INCREMENTAL | TANKERING

        // From the designation, overridable. supplierId/contractId above are
        // the fuel side; these two are the into-plane side, and D's rule is
        // that they stay EMPTY where the supplier fuels its own product.
        intoPlaneAgentId    : UUID,
        intoPlaneContractId : UUID,

        // The plan this order is raised against. Derived from the flight's
        // ACTIVE plan when omitted - it comes back null on every order today,
        // so a creation path that sets it is what makes the link real rather
        // than modelled.
        dispatchPlanId  : UUID,
        conversionDensity : Decimal(10,4),

        // CONDITIONAL. parent_order is mandatory on AMENDMENT and INCREMENTAL
        // and must be ABSENT on ORIGINAL; tankering_sectors only where the
        // order is tankering.
        parentOrderId   : UUID,
        tankeringSectors : Integer,

        // Required only where the plan carries a figure AND the quantity
        // differs from it. See db/order-plan-variance.cds for the three
        // states and why the third has no field at all.
        quantityVarianceReason : String(500)
    ) returns FuelOrders;

    /**
     * Generate next order number for a station
     * Format: FO-{STATION}-{YYYYMMDD}-{SEQ}
     */
    function generateOrderNumber(stationCode: String, orderDate: Date) returns String;

    /**
     * Generate next delivery number for a station
     * Format: EPD-{STATION}-{YYYYMMDD}-{SEQ}
     */
    function generateDeliveryNumber(stationCode: String, deliveryDate: Date) returns String;

    /**
     * Get orders by station with summary statistics
     */
    function getOrdersByStation(stationCode: String, fromDate: Date, toDate: Date) returns OrderSummary;

    /**
     * Get orders by supplier with summary statistics
     */
    function getOrdersBySupplier(supplierId: UUID, fromDate: Date, toDate: Date) returns OrderSummary;

    /**
     * Import flight dispatch data from Excel
     * Maps dispatch records to existing fuel orders via flight_number + flight_date
     * Updates FUEL_ORDERS.dispatch_fuel_order_id with external dispatch ID
     *
     * Required columns: FUEL_ORDER_ID, FLIGHT_NUMBER, FLIGHT_DATE, TAIL_NUMBER,
     *                   ATD, DISPATCH_QTY_KG, ROB_DEPARTURE_KG, PAYLOAD_KG,
     *                   CAPTAIN_ID, DISPATCHER_ID, DISPATCH_TIMESTAMP, DISPATCH_SOURCE
     * Optional columns: ATA, FLIGHT_LEVEL, WIND_COMPONENT, ALTERNATE_AIRPORT,
     *                   OFPLAN_REFERENCE, REMARKS
     */
    action importFlightDispatchExcel(
        fileContent : LargeBinary,
        fileName    : String(255),
        // WP-07B. ACCEPT_PROVISIONAL or REJECT. See planning-service.cds.
        unknownTailPolicy : String(20)
    ) returns DispatchImportResult;

    // ========================================================================
    // TYPE DEFINITIONS
    // ========================================================================

    type PricingResult {
        unitPrice       : Decimal(15,4);
        currency        : String(3);
        cpeIndex        : Decimal(10,4);
        effectiveDate   : Date;
        contractNumber  : String(20);
        priceType       : String(20);
    };

    type SignatureResult {
        success         : Boolean;
        deliveryNumber  : String(25);
        s4PONumber      : String(10);
        s4GRNumber      : String(10);
        orderStatus     : String(20);
        message         : String(500);
    };

    type OrderSummary {
        totalOrders     : Integer;
        totalQuantity   : Decimal(15,2);
        totalAmount     : Decimal(15,2);
        currency        : String(3);
        byStatus        : array of StatusCount;
        byPriority      : array of PriorityCount;
    };

    type StatusCount {
        status  : String(20);
        count   : Integer;
        amount  : Decimal(15,2);
    };

    type PriorityCount {
        priority : String(10);
        count    : Integer;
    };

    /**
     * Temperature Correction Result (FDD-05)
     * Applies ASTM D1250 correction to 15°C reference
     */
    type ReconciliationResult {
        deliveryNumber      : String(25);
        meteredMassKg       : Decimal(15,2);   // Sum of ticket quantity_kg
        fqisMassKg          : Decimal(12,2);   // fob_after - fob_before
        reconVarianceKg     : Decimal(12,2);   // Null where no comparison was made
        reconStatus         : String(20);
        supplierCount       : Integer;
        toleranceKg         : Decimal(12,2);   // Null where no comparison was made
        toleranceSource     : String(20);      // Which rule produced the threshold
        fobSource           : String(20);
        evidence            : String(500);     // How the status was reached
    }

    /**
     * WP-34. `derived` is not decoration: APU401's rule is that every figure
     * produced without a meter says so, and a consumer must be able to tell
     * without inference.
     */
    type GaugeDerivationResult {
        deliveryNumber      : String(25);
        derived             : Boolean;         // Always true on success
        fobSource           : String(20);      // ACARS_DERIVED
        fobDeltaKg          : Decimal(12,2);   // The reconstructed uplift
        groundBurnKg        : Decimal(12,2);   // The APU adjustment, an INPUT here
        arrivingFlight      : String(40);
        departingFlight     : String(40);
        apuCycles           : Integer;         // How many cycles fed the adjustment
        evidence            : String(500);     // The arithmetic, reproducible from the row
    }

    type TemperatureCorrectionResult {
        success                 : Boolean;
        deliveryNumber          : String(25);
        measuredQuantity        : Decimal(12,2);
        measuredTemperature     : Decimal(5,2);
        measuredDensity         : Decimal(8,4);
        correctionFactor        : Decimal(8,6);
        correctedQuantity       : Decimal(12,2);
        referenceTemperature    : Decimal(5,2);  // Always 15°C
        message                 : String(500);
    };

    /**
     * Delivery Validation Result (FDD-05)
     */
    type DeliveryValidationResult {
        isValid         : Boolean;
        deliveryNumber  : String(25);
        errors          : array of ValidationError;
        warnings        : array of ValidationError;
    };

    type ValidationError {
        code        : String(10);   // EPD4xx error codes
        field       : String(50);
        message     : String(500);
        severity    : String(10);   // ERROR / WARNING
    };

    /**
     * Flight Dispatch Import Result
     */
    type DispatchImportResult {
        success              : Boolean;
        fileName             : String(255);
        dispatchesProcessed  : Integer;
        dispatchesCreated    : Integer;
        dispatchesSuperseded : Integer;   // WP-18: previous plan versions retired
        dispatchesSkipped    : Integer;
        ordersUpdated        : Integer;
        errors               : array of DispatchImportError;
        message              : String(500);
    };

    type DispatchImportError {
        row      : Integer;
        field    : String(50);
        message  : String(500);
        severity : String(10);   // ERROR / WARNING
    };

    // ========================================================================
    // ERROR CODES (FDD-05 Section 7.6.5)
    // ========================================================================
    // EPD401 - Delivered quantity exceeds tolerance (>5% variance)
    // EPD402 - Missing required signature before status change
    // EPD403 - Temperature out of range (-40°C to +50°C)
    // EPD404 - Density out of specification (0.775 - 0.840 kg/L)
    // EPD410 - Duplicate ticket number for supplier
    // EPD411 - Meter reading does not match ticket quantity
    // INT401 - S/4HANA PO creation failed
    // INT402 - S/4HANA GR posting failed
    // INT403 - External supplier system communication timeout
    // INT404 - Object Store PDF upload failed
    //
    // Flight Schedule Excel Import
    // IMP401 - Invalid file format (not .xlsx/.xls)
    // IMP402 - Missing required columns in Excel
    // IMP403 - Airport not found in master data
    // IMP404 - Aircraft type not found in master data
    // IMP405 - Duplicate flight (same flight_number + flight_date)
    // IMP406 - Supplier not found in master data
    // IMP407 - Product not found in master data
    // IMP408 - Contract not found in master data
}
