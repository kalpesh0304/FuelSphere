/**
 * FuelSphere - Fuel Order Service Fiori Annotations
 * Document: FDD-04 - Fuel Orders & Milestones Module
 *
 * UI Screens:
 * - FO-001: Fuel Order Overview (List Report)
 * - FO-002: Fuel Order Detail (Object Page)
 * - FO-003: Create Fuel Order
 * - FO-004: Fuel Order Edit
 *
 * Based on FIGMA specifications: fuelsphere-screen-interactions.md
 */

using FuelOrderService from './order-service';

// ============================================================================
// FUEL ORDERS - List Report (FO-001) and Object Page (FO-002)
// ============================================================================

annotate FuelOrderService.FuelOrders with @(
    // ----------------------------------------------------------------------------
    // List Report Configuration (FO-001)
    // ----------------------------------------------------------------------------
    UI: {
        // Header Info for Object Page
        HeaderInfo: {
            TypeName       : 'Fuel Order',
            TypeNamePlural : 'Fuel Orders',
            Title          : { Value: order_number },
            Description    : { Value: station_code },
            ImageUrl       : 'sap-icon://shipping-status'
        },

        // Selection Fields for Filter Bar
        SelectionFields: [
            station_code,
            supplier_ID,
            status,
            priority,
            requested_date,
            product_ID,
            flight_number
        ],

        // Line Item columns for List Report table
        LineItem: [
            { Value: order_number, Label: 'Order Number', ![@UI.Importance]: #High },
            { Value: requested_date, Label: 'Order Date', ![@UI.Importance]: #High },
            { Value: flight_number, Label: 'Flight', ![@UI.Importance]: #Medium },
            { Value: station_code, Label: 'Station', ![@UI.Importance]: #High },
            { Value: supplier.supplier_name, Label: 'Supplier', ![@UI.Importance]: #High },
            // THE SUPPLIER'S NUMBERS ON THE ORDER ITSELF. Every ticket under
            // an order is with this one supplier, so the number the purchase
            // order will carry to S/4 is a property of the order, not
            // something to be looked up a page deeper.
            { Value: supplier.supplier_code, Label: 'Supplier code', ![@UI.Importance]: #Medium },
            { Value: supplier.s4_vendor_no,  Label: 'SAP supplier no', ![@UI.Importance]: #Medium },
            { Value: product.product_name, Label: 'Fuel Type', ![@UI.Importance]: #Medium },
            { Value: ordered_quantity, Label: 'Quantity', ![@UI.Importance]: #High },
            { Value: ordered_quantity_cv, Label: 'Quantity (carrier)', ![@UI.Importance]: #High },
            {
                Value: status,
                Label: 'Status',
                Criticality: statusCriticality,
                ![@UI.Importance]: #High
            },

            { Value: priority, Label: 'Priority', Criticality: priorityCriticality, ![@UI.Importance]: #Medium },
            { Value: s4_po_number, Label: 'PO Number', ![@UI.Importance]: #Low }
            // No cross-app nav DataField here: this LineItem is FuelOrders'
            // OWN default (used by this app's own List Report). FlightSchedule's
            // embedded "Fuel Orders" section targets 'orders/@UI.LineItem',
            // which resolves to PlanningService.FuelOrders — a DIFFERENT,
            // unqualified LineItem (planning-fiori-annotations.cds) — not this
            // one. Verified against the compiled EDMX, not assumed: the earlier
            // comment here claiming they were "the same unqualified LineItem"
            // was wrong. That row click is wired via
            // flightSchedule/webapp/manifest.json's navigation.orders.display
            // override instead.
        ],

        // Presentation Variant for default sorting
        PresentationVariant: {
            SortOrder: [
                { Property: requested_date, Descending: true },
                { Property: order_number, Descending: true }
            ],
            Visualizations: [
                '@UI.LineItem'
            ]
        },

        // ----------------------------------------------------------------------------
        // Object Page Configuration (FO-002)
        // ----------------------------------------------------------------------------

        // Header Facets (Key facts displayed in header)
        HeaderFacets: [
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#OrderStatus',
                Label  : 'Status'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#OrderQuantity',
                Label  : 'Quantity'
            }
            // The Amount header facet held unit price, total and currency.
            // All three are off the Fuel Order screens now, so the facet and
            // its field group went with them rather than being left to
            // render an empty panel.
        ],

        // Field Groups for Header
        FieldGroup#OrderStatus: {
            Label: 'Status',
            Data: [
                { Value: status, Criticality: statusCriticality },
                { Value: priority, Criticality: priorityCriticality }
            ]
        },

        FieldGroup#OrderQuantity: {
            Label: 'Quantity',
            Data: [
                // The label no longer says kg. WP-11 made the unit a field,
                // and a header that hardcodes one is wrong the moment an
                // order is placed in litres.
                { Value: ordered_quantity, Label: 'Ordered' },
            { Value: ordered_quantity_cv, Label: 'Ordered (carrier)' },
                { Value: uom_code, Label: 'UoM' }
            ]
        },

        // unit_price and total_amount removed from every Fuel Order screen.
        // The columns and the derivation in order-service.js stay - Invoice,
        // Planning and Analytics all read total_amount, and a three-way
        // match with no order value to match against is not a match.

        // Object Page Facets (Sections)
        Facets: [
            // Section 1: Order Details
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#OrderDetails',
                Label  : 'Order Details'
            },
            // Section 2: Station & Supplier
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#StationSupplier',
                Label  : 'Station & Supplier'
            },
            // Section 3: Quantity & Pricing
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#QuantityPricing',
                Label  : 'Quantity & Pricing'
            },
            // Section 4: S/4HANA References
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#S4References',
                Label  : 'S/4HANA References'
            },
            // UI-B-03. The dispatch plan this order was raised against. A
            // to-one association whose target is on the same service, so the
            // whole regulated stack is one click from the order.
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'OrderDispatchPlan',
                Target : 'dispatch_plan/@UI.FieldGroup#RegulatedStack',
                Label  : 'Operational Flight Plan'
            },
            // Section 5: Fuel Deliveries (ePOD)
            {
                $Type  : 'UI.ReferenceFacet',
                Target : 'deliveries/@UI.LineItem',
                Label  : 'Deliveries (ePOD)'
            },
            // Section 6: Fuel Tickets
            {
                $Type  : 'UI.ReferenceFacet',
                Target : 'tickets/@UI.LineItem',
                Label  : 'Fuel Tickets'
            },
            // Section 7: Journey Progress
            {
                $Type: 'UI.ReferenceFacet',
                Target: '@UI.FieldGroup#JourneyProgress',
                Label: 'Journey Progress'
            },
            // SECTION 8 WAS COCKPIT CREW REVIEW, removed 1 Oct 2026. The
            // field group is left defined below: the columns still exist and
            // the data is still written, so nothing is lost by taking the
            // section off the page, and putting it back is one facet.
            // Section 9: Administrative
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#Administrative',
                Label  : 'Administrative'
            }
        ],

        // Field Group: Order Details
        FieldGroup#OrderDetails: {
            Label: 'Order Details',
            Data: [
                { Value: order_category, Label: 'Order Type' },
                // ---- WHERE THIS ORDER'S FUEL COMES FROM, 9 Dec 2026 -----
                //
                // ASKED FOR HERE SPECIFICALLY: "In Order details section
                // provide a field (fuel supply source) with dropdown (Self
                // and Supplier)".
                //
                // A DROPDOWN BECAUSE IT HAS A CODE LIST BEHIND IT, not
                // because the type is an enum. An enum reaches OData as a
                // plain string and Fiori gives a string a TEXT BOX - the
                // field offering a choice of two would be one somebody typed
                // SUPPLIER into, and mistyped. UpliftSources is the
                // collection the picker reads, and it is the SAME list the
                // fuel ticket reads for uplift_source.
                //
                // IT SITS SECOND, directly under the order type, because it
                // decides what the rest of the page means: which supplier
                // fields apply, and whether S/4 sees a purchase order or a
                // stock transport order.
                { Value: fuel_supply_source, Label: 'Fuel Supply Source' },
                { Value: order_number, Label: 'Order Number' },
                { Value: requested_date, Label: 'Requested Date' },
                { Value: requested_time, Label: 'Requested Time' },
                { Value: flight_ID, Label: 'Flight' },
                // Read through the association, so it follows whatever flight
                // is picked without a second column to keep in step - and it
                // resolves on a draft row, which a calculated column does not.
                { Value: flight.flight_date, Label: 'Flight Date' },
                { Value: priority, Label: 'Priority' },
                { Value: status, Label: 'Status' },
                { Value: notes, Label: 'Notes' },
                // WP-33
                { Value: parent_order_ID, Label: 'Amends / Increments Order' },
                { Value: order_relationship, Label: 'Order Relationship' }
            ]
        },

        // Field Group: Station & Supplier
        //
        // ---- WHAT SELF-SUPPLY DOES TO THIS CARD, 9 Dec 2026 -------------
        //
        // ASKED FOR IN THESE WORDS: "If it's selected as self then keep the
        // supplier related fields in station and supplier section blank or
        // NA", and "it should have additional fields into-plane agent details
        // based on the mapping apps data".
        //
        // THE FIVE SUPPLIER FIELDS EMPTY THEMSELVES. All five read THROUGH
        // the supplier and contract associations, and a self-supplied order
        // carries neither, so there is nothing to hide conditionally - the
        // card goes blank on its own. What it needed was not hiding but
        // EXPLAINING, which is why the supply source leads the card: five
        // blanks with nothing above them read as an order somebody failed to
        // finish, and the one word turns them into "there is no vendor,
        // because we are supplying it".
        //
        // THE INTO-PLANE BLOCK IS VIRTUAL and resolved at READ through the
        // mapping tables - see srv/order-service.cds. It is NOT copied onto
        // the order, because the mapping apps go on maintaining it: a frozen
        // copy would name last month's agent with no way to tell a stale
        // value from a deliberate one.
        FieldGroup#StationSupplier: {
            Label: 'Station & Supplier',
            Data: [
                { Value: station_code, Label: 'Station Code' },
                { Value: airport.airport_name, Label: 'Airport' },
                { Value: fuel_supply_source, Label: 'Fuel Supply Source' },
                { Value: supplier.supplier_name, Label: 'Supplier' },
                { Value: supplier.supplier_code, Label: 'Supplier code' },
                { Value: supplier.s4_vendor_no,  Label: 'SAP supplier no' },
                { Value: supplier.supplier_type, Label: 'Supplier Type' },
                { Value: contract.contract_number, Label: 'Contract' },

                // WHAT THE MAPPINGS SAY, beside what this order says. An
                // order raised against a supplier at a station configured to
                // supply itself is not refused - there are good reasons for
                // it, a tank out of service being the obvious one - but it
                // should be VISIBLE rather than silent.
                { Value: mappedSupplyMode,   Label: 'Mapped supply source' },
                { Value: mappedFuelSupplier, Label: 'Mapped fuel supplier' },

                // ---- INTO-PLANE, FROM THE MAPPING APPS ------------------
                { Value: intoPlaneMode,         Label: 'Into-plane arrangement' },
                { Value: intoPlaneAgentName,    Label: 'Into-plane agent' },
                { Value: intoPlaneAgentCode,    Label: 'Into-plane agent code' },
                { Value: intoPlaneContractNo,   Label: 'Handling contract' },
                // "It is not sufficient to map the contract, the contract
                // line item level should also be mapped" - 19 Oct 2026. The
                // service PO has to know which line it calls off.
                { Value: intoPlaneContractLine, Label: 'Handling contract line item' }
            ]
        },

        // Field Group: Quantity & Pricing
        FieldGroup#QuantityPricing: {
            Label: 'Quantity & Pricing',
            Data: [
                { Value: product.product_name, Label: 'Fuel Product' },
                { Value: product.specification, Label: 'Specification' },
                { Value: ordered_quantity, Label: 'Ordered Quantity' },
            { Value: ordered_quantity_cv, Label: 'Ordered Quantity (carrier)' },
                { Value: uom_code, Label: 'Unit of Measure' },
                // WP-11 / decision A2. Planning is in kilograms and the order
                // is in volume, so the order carries the mass it was
                // converted from, the density used, and which configuration
                // row supplied it. Shown together because the three only mean
                // anything as a set: they exist so the conversion can be
                // reproduced from the order alone.
                { Value: ordered_quantity_cm, Label: 'Ordered Quantity' },
                { Value: conversion_density, Label: 'Conversion Density' },
                { Value: conversion_source, Label: 'Density Source' },

                // WP-33
                { Value: is_tankering, Label: 'Tankering' },
                { Value: tankering_sectors, Label: 'Tankering Sectors' }
            ]
        },

        // Field Group: S/4HANA & External References
        // ---- THE TWO ARMS OF THIS CARD, 9 Dec 2026 ----------------------
        //
        // ASKED FOR IN THESE WORDS: "S/4 Hana references tab should have
        // additional fields STO No. STO Status ... These fields will be NA in
        // case of uplift from supplier. these will be filled only in case of
        // uplift by Self."
        //
        // NA IS WHAT AN EMPTY FIELD MEANS HERE, and it is produced rather
        // than written. The purchase order is filled on the supplier path and
        // the stock transport order on the self path, and NEITHER IS EVER
        // FILLED ON BOTH - so each arm is empty exactly when it does not
        // apply. Hiding the inapplicable arm was the alternative and it is
        // worse: the card would change shape between orders, and a reader
        // cannot tell a hidden section from an absent one.
        //
        // The supply source leads the card for the same reason it leads the
        // station card - it is what tells the reader which arm to read.
        FieldGroup#S4References: {
            Label: 'S/4HANA & External References',
            Data: [
                { Value: fuel_supply_source, Label: 'Fuel Supply Source' },
                { Value: s4_po_number, Label: 'Purchase Order' },
                { Value: s4_po_item, Label: 'PO Item' },
                { Value: dispatch_fuel_order_id, Label: 'Dispatch Order ID' }
            ]
        },

        // Field Group: Cockpit Crew Review
        FieldGroup#CrewReview: {
            Label: 'Cockpit Crew Review',
            Data: [
                { Value: crew_review_status, Label: 'Review Status' },
                { Value: crew_reviewed_by, Label: 'Reviewed By (Captain)' },
                { Value: crew_reviewed_at, Label: 'Reviewed At' },
                { Value: crew_adjusted_quantity, Label: 'Crew Adjusted Quantity' },
            { Value: crew_adjusted_quantity_cv, Label: 'Crew Adjusted Quantity (carrier)' },
                { Value: crew_adjustment_reason, Label: 'Adjustment Reason' },
                { Value: crew_notes, Label: 'Crew Notes' }
            ]
        },

        // Field Group: Journey Progress
        FieldGroup#JourneyProgress: {
            Label: 'Fuel Order Journey',
            Data: [
                { Value: status, Label: 'Order Status' },
                { Value: dispatch_fuel_order_id, Label: 'Dispatch Reference' },
                { Value: crew_review_status, Label: 'Crew Review' },
                { Value: s4_po_number, Label: 'S/4 PO Number' },
                // WP-33
                { Value: communicated_at, Label: 'Communicated At' },
                { Value: communication_status, Label: 'Communication Status' },
                { Value: communication_reference, Label: 'Communication Reference' }
            ]
        },

        // Field Group: Administrative
        FieldGroup#Administrative: {
            Label: 'Administrative',
            Data: [
                { Value: created_at, Label: 'Created At' },
                { Value: created_by, Label: 'Created By' },
                { Value: modified_at, Label: 'Modified At' },
                { Value: modified_by, Label: 'Modified By' },
                { Value: cancelled_reason, Label: 'Cancellation Reason' },
                { Value: cancelled_by, Label: 'Cancelled By' },
                { Value: cancelled_at, Label: 'Cancelled At' }
            ]
        },

        // Object page custom action buttons
        Identification  : [
            // CAPTURE A TICKET FROM THE ORDER IN FRONT OF YOU.
            //
            // In UI.Identification because that is where both conventions in
            // this repository put an object-page action, and because NOTHING
            // HERE CAN RENDER A PAGE TO CHECK ANY OTHER FORM: $fiori-preview
            // bootstraps from ui5.sap.com, which is 403 in the build
            // container, so its 200 is a route resolving and no pixels. The
            // form with local precedent is the only defensible choice.
            //
            // Not critical and not guarded: decision A1, the fuel is in the
            // tanks before a ticket exists. `submit` below carries
            // IsActionCritical because it commits money; this records what
            // already happened.
            {
                $Type : 'UI.DataFieldForAction',
                Action : 'FuelOrderService.createFuelTicket',
                Label : 'Capture Fuel Ticket',
                ![@UI.Importance] : #High
            },
            {
                $Type : 'UI.DataFieldForAction',
                Action : 'FuelOrderService.submit',
                Label : 'Submit',
                ![@UI.Importance] : #High,
                ![@UI.Criticality]: #Positive,
            },
            {
                $Type: 'UI.DataFieldForAction',
                Action: 'FuelOrderService.crewReview',
                Label: 'Crew Review',
                Criticality: 2
            }
        ],
    }
);

// Virtual element for status criticality
annotate FuelOrderService.FuelOrders with {
    // Status criticality mapping
    // Draft = Neutral (0), Submitted = Information (1), Confirmed = Positive (3)
    // InProgress = Warning (2), Delivered = Positive (3), Cancelled = Negative (1)
    status @Common.Text: {
        $value: status,
        ![@UI.TextArrangement]: #TextOnly
    };
};

// Field-level annotations for FuelOrders
annotate FuelOrderService.FuelOrders with {
    // WP-33
    communicated_at              @title: 'Communicated At';
    // WP-33. The @title goes on the ASSOCIATION: CAP propagates it to the
    // generated foreign key, which is the property that actually renders.
    // Without it parent_order_ID shows its technical name on screen.
    parent_order                 @title: 'Amends / Increments Order';
    communication_status         @title: 'Communication Status';
    communication_reference      @title: 'Communication Reference';
    order_relationship           @title: 'Order Relationship';
    is_tankering                 @title: 'Tankering';
    tankering_sectors            @title: 'Tankering Sectors';
    // WP-D. The @title goes on the ASSOCIATION, exactly as parent_order above:
    // CAP propagates it to the generated foreign key, which is the property
    // that renders. ui02 EXIT-2 caught both of these emitting
    // into_plane_agent_ID and into_plane_contract_ID as their technical names.
    into_plane_agent             @title: 'Into-Plane Agent';
    into_plane_contract          @title: 'Into-Plane Contract';
    ID              @UI.Hidden;
    order_number    @title: 'Order Number' @Common.FieldControl: #ReadOnly;
    flight_number   @title: 'Flight';
    station_code    @title: 'Station' @mandatory;
    requested_date  @title: 'Delivery Date' @mandatory;
    requested_time  @title: 'Delivery Time';
    ordered_quantity @title: 'Quantity (kg)' @mandatory @Measures.Unit: uom_code;
    unit_price      @title: 'Unit Price' @Measures.ISOCurrency: currency_code ;
    total_amount    @title: 'Total Amount' @Measures.ISOCurrency: currency_code @Common.FieldControl: #ReadOnly;
    currency_code   @title: 'Currency';
    uom_code        @title: 'UoM';
    priority        @title: 'Priority';
    status          @title: 'Status' @Common.FieldControl: #ReadOnly;
    notes           @title: 'Notes' @UI.MultiLineText;
    s4_po_number    @title: 'PO Number' @Common.FieldControl: #ReadOnly;
    s4_po_item      @title: 'PO Item' @Common.FieldControl: #ReadOnly;
    dispatch_fuel_order_id @title: 'Dispatch Order ID' @Common.FieldControl: #ReadOnly;
    cancelled_reason @title: 'Cancellation Reason' @UI.MultiLineText;
    cancelled_by    @title: 'Cancelled By' @Common.FieldControl: #ReadOnly;
    cancelled_at    @title: 'Cancelled At' @Common.FieldControl: #ReadOnly;
    created_at      @title: 'Created At' @Common.FieldControl: #ReadOnly;
    created_by      @title: 'Created By' @Common.FieldControl: #ReadOnly;
    modified_at     @title: 'Modified At' @Common.FieldControl: #ReadOnly;
    modified_by     @title: 'Modified By' @Common.FieldControl: #ReadOnly;
};

// Field-level annotations for Crew Review fields
annotate FuelOrderService.FuelOrders with {
    crew_review_status     @title: 'Crew Review Status';
    crew_reviewed_by       @title: 'Reviewed By (Captain)';
    crew_reviewed_at       @title: 'Crew Review Time';
    crew_adjusted_quantity @title: 'Crew Adjusted Qty (kg)';
    crew_adjustment_reason @title: 'Adjustment Reason';
    crew_notes             @title: 'Crew Notes' @UI.MultiLineText;
};

// Value Help for associations
annotate FuelOrderService.FuelOrders with {
    airport @(
        Common: {
            Text: airport.airport_name,
            TextArrangement: #TextFirst,
            ValueList: {
                Label: 'Airports',
                CollectionPath: 'Airports',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: airport_ID, ValueListProperty: 'ID' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'iata_code' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'airport_name' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'city' }
                ]
            }
        }
    );

    supplier @(
        Common: {
            Text: supplier.supplier_name,
            TextArrangement: #TextFirst,
            ValueList: {
                Label: 'Suppliers',
                CollectionPath: 'Suppliers',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: supplier_ID, ValueListProperty: 'ID' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'supplier_code' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'supplier_name' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'supplier_type' }
                ]
            }
        }
    );

    contract @(
        Common: {
            Text: contract.contract_number,
            TextArrangement: #TextFirst,
            ValueList: {
                Label: 'Contracts',
                CollectionPath: 'Contracts',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: contract_ID, ValueListProperty: 'ID' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'contract_number' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'contract_name' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'valid_from' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'valid_to' }
                ]
            }
        }
    );

    product @(
        Common: {
            Text: product.product_name,
            TextArrangement: #TextFirst,
            ValueList: {
                Label: 'Products',
                CollectionPath: 'Products',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: product_ID, ValueListProperty: 'ID' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'product_code' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'product_name' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'product_type' }
                ]
            }
        }
    );

    flight @(
        Common: {
            Label: 'Flight',
            Text: flight.flight_number,
            // TextOnly, not TextFirst. TextFirst renders the text AND the key
            // it stands for - "AC412 (e5f6a7b8-5555-4000...)" - which puts a
            // GUID in front of an operator on the order screen. The key is
            // still what the field holds and what the F4 writes back; it is
            // simply not something anyone needs to read.
            TextArrangement: #TextOnly,
            ValueList: {
                Label: 'Flight Detail',
                CollectionPath: 'FlightSchedule',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: flight_ID, ValueListProperty: 'ID' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'flight_number' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'flight_date' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'origin_airport' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'destination_airport' }
                ]
            }
        }
    );

    uom_code @(
        Common : { 
            Text : uom.uom_name,
            ValueList : {
                $Type : 'Common.ValueListType',
                CollectionPath : 'UnitsOfMeasure',
                Parameters : [
                    {
                        $Type : 'Common.ValueListParameterInOut',
                        LocalDataProperty : uom_code,
                        ValueListProperty : 'uom_code',
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'uom_name',
                    }
                ],
            },
         },
    );

    currency_code @(
        Common : { 
            Text : currency.currency_name,
            TextArrangement : #TextFirst,
            ValueList : {
                $Type : 'Common.ValueListType',
                CollectionPath : 'Currencies',
                Parameters : [
                    {
                        $Type : 'Common.ValueListParameterInOut',
                        LocalDataProperty : currency_code,
                        ValueListProperty : 'currency_code',
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'currency_name',
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'symbol',
                    },
                ],
            },
         },
    );

    priority @(
        Common : { 
            ValueListWithFixedValues: true,
            Text : priority,
            TextArrangement : #TextOnly
         }
    );

    station_code @(
        Common: {
            ValueList : {
                $Type : 'Common.ValueListType',
                CollectionPath: 'StationLookup',
                Parameters: [
                    {
                        $Type : 'Common.ValueListParameterInOut',
                        LocalDataProperty : station_code,
                        ValueListProperty : 'station_code',
                    },
                    // Only the order's own carrier's contracts (27 Oct 2026).
                    // carrier_code is filled at write from the order's flight
                    // (srv/lib/carrier-units.js); an order with none yet sees
                    // every contract at the station, as before.
                    {
                        $Type : 'Common.ValueListParameterIn',
                        LocalDataProperty : carrier_code,
                        ValueListProperty : 'carrier_code',
                    },
                     {
                        $Type             : 'Common.ValueListParameterOut',
                        LocalDataProperty : airport_ID,   // Auto-generated by CAP Association
                        ValueListProperty : 'airport_ID'
                    },
                    {
                        $Type             : 'Common.ValueListParameterOut',
                        LocalDataProperty : supplier_ID,  // Auto-generated by CAP Association
                        ValueListProperty : 'supplier_ID'
                    },
                    {
                        $Type             : 'Common.ValueListParameterOut',
                        LocalDataProperty : contract_ID,  // Auto-generated by CAP Association
                        ValueListProperty : 'contract_ID'
                    },
                    { 
                        $Type : 'Common.ValueListParameterOut',
                        LocalDataProperty : product_ID,
                        ValueListProperty : 'product_ID'
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'airport_name',
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'contract_number',
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'supplier_name',
                    },
                    {
                        $Type : 'Common.ValueListParameterDisplayOnly',
                        ValueListProperty : 'product_name',
                    }
                ]
            },
        }
    );
};

annotate FuelOrderService.FuelOrders @(
    Common.SideEffects #StationChanged : {
        SourceProperties : [ station_code ],
        TargetEntities   : [
            airport,
            supplier,
            contract,
            product
        ]
    },

    // Picking a flight fills the flight date beside it. TargetEntities rather
    // than TargetProperties because the date is read THROUGH the association -
    // naming `flight` re-reads the whole target and the displayed date with it.
    Common.SideEffects #FlightPicked : {
        SourceProperties : [ flight_ID ],
        // THE DISPATCH PLAN AND EVERYTHING IT DRIVES (Sep 2026). Picking a
        // flight resolves that flight's ACTIVE plan and takes the uplift from
        // it (order-service.js). Without these targets the server had the
        // figures and the SCREEN did not: the Dispatch Plan section stayed
        // empty and both quantities stayed blank until the page was reloaded.
        // dispatch_plan is named as an ENTITY because the section reads
        // THROUGH the association - naming the association re-reads the whole
        // plan and the fields shown from it.
        TargetEntities   : [ flight, dispatch_plan ],
        TargetProperties : [ 'dispatch_plan_ID', 'ordered_quantity_kg', 'ordered_quantity',
                             'uom_code', 'conversion_density', 'conversion_source', 'total_amount' ]
    },

    // The density is typed, and both quantities follow it.
    Common.SideEffects #DensityChanged : {
        SourceProperties : [ conversion_density ],
        TargetProperties : [ 'ordered_quantity', 'total_amount' ]
    },

    Common.SideEffects #updTotAmt : {
        SourceProperties: [ ordered_quantity, unit_price],
        TargetProperties: [ 'total_amount' ]
    }
);

// ============================================================================
// FUEL DELIVERIES - Line Item in Order Detail and standalone List
// ============================================================================

// order_ID is fixed here by the nav-property path the moment a delivery is
// added inline (same mechanism documented on FuelTickets' equivalent below) -
// never chosen by the user in this context. flight_number and aircraft_reg
// still need the UI told to re-fetch them once populateDeliveryFromOrder
// (order-service.js) writes them into the draft on the row's first CREATE.
annotate FuelOrderService.FuelDeliveries with @(
    Common.SideEffects #OrderPicked: {
        SourceProperties : [order_ID],
        // All quoted - an unquoted entry compiles to <Path> and Fiori
        // Elements ignores it. See DeliveryService.FuelDeliveries' copy.
        TargetProperties : ['flight_ID', 'flight/flight_number', 'flight/flight_date',
                            'flight_number', 'aircraft_reg', 'uom_code']
    },
    // Matches DeliveryService.FuelDeliveries' #GaugeReadings.
    Common.SideEffects #GaugeReadings: {
        SourceProperties : [fob_before_kg, fob_after_kg, fob_at_arrival_kg],
        TargetProperties : ['delivered_quantity', 'uom_code', 'fob_delta_kg', 'ground_burn_kg']
    }
);

annotate FuelOrderService.FuelDeliveries with @(
    UI: {
        HeaderInfo: {
            TypeName       : 'Delivery',
            TypeNamePlural : 'Deliveries',
            Title          : { Value: delivery_number },
            Description    : { Value: status }
        },

        // Line Item for embedded table in Order Object Page
        LineItem: [
            { Value: delivery_number, Label: 'Delivery Number', ![@UI.Importance]: #High },
            { Value: flight_number, Label: 'Flight', ![@UI.Importance]: #Medium },
            { Value: flight_date, Label: 'Flight Date', ![@UI.Importance]: #Medium },
            { Value: delivery_date, Label: 'Date', ![@UI.Importance]: #High },
            { Value: delivery_time, Label: 'Time', ![@UI.Importance]: #Medium },
            { Value: delivered_quantity, Label: 'Delivered', ![@UI.Importance]: #High },
            { Value: delivered_quantity_cv, Label: 'Delivered (carrier)', ![@UI.Importance]: #High },
            { Value: temperature, Label: 'Temp (C)', ![@UI.Importance]: #Low },
            { Value: density, Label: 'Density', ![@UI.Importance]: #Low },
            {
                Value: status,
                Label: 'Status',
                Criticality: statusCriticality,
                ![@UI.Importance]: #High
            },
            { Value: variance_flag, Label: 'Variance', Criticality: varianceCriticality, ![@UI.Importance]: #Medium },

            // WP-17. recon_status and recon_variance_kg are adjacent
            // deliberately: a variance figure with no verdict beside it cannot
            // be judged, and a verdict with no figure cannot be checked.
            // fob_source belongs with them because it is what set the
            // threshold - the same variance is a pass on a crew reading and a
            // failure on an ACARS one.
            { Value: flight_variance_cm, Label: 'Flight Variance', ![@UI.Importance]: #High },
            {
                Value: flight_variance_status,
                Label: 'Flight Variance Status',
                Criticality: { $edmJson: { $If: [
                    { $Eq: [{ $Path: 'flight_variance_status' }, 'RECONCILED'] }, 3,
                    { $If: [ { $Eq: [{ $Path: 'flight_variance_status' }, 'VARIANCE'] }, 1, 2 ] } ] } },
                ![@UI.Importance]: #Medium
            },
            { Value: fob_source, Label: 'FOB Source', ![@UI.Importance]: #Medium },

            { Value: aircraft_reg, Label: 'Aircraft Reg', ![@UI.Importance]: #High },
            { Value: s4_gr_number, Label: 'GR Number', ![@UI.Importance]: #Low },
            { Value: pilot_name, Label: 'Pilot', ![@UI.Importance]: #Low },
            { Value: ground_crew_name, Label: 'Ground Crew', ![@UI.Importance]: #Low }
            // No toolbar DataField here for now - removed pending the
            // field-level @Common.SemanticObject link approach, being
            // tested first on Fuel Tickets only.
        ],

        // WP-UI-01: a list with no filter bar makes an operator scroll.
        SelectionFields: [
            delivery_date,
            aircraft_reg,
            status,
            recon_status,
            fob_source,
            flight_number,
            // THE FLIGHT'S OWN DATE, beside the delivery's. They differ on a
            // night turnaround, and a delivery is looked for by the flight it
            // fuelled.
            flight_date
        ],

        Facets: [
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'AircraftOrder',
                Target : '@UI.FieldGroup#AircraftOrder',
                Label  : 'Aircraft & Fuel Order'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#DeliveryDetails',
                Label  : 'Delivery Details'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#QualityMeasurements',
                Label  : 'Quality Measurements'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#AircraftGauge',
                Label  : 'Aircraft Gauge (FOB)'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#FlightVariance',
                Label  : 'Variance'
            }
        ],

        // ALL THREE READ-ONLY HERE, because all three are already decided:
        // the delivery is being raised from inside the order, so order_ID
        // comes from the nav path, the flight comes from the order, and
        // aircraft_reg comes from the flight (populateDeliveryFromOrder).
        // There is nothing for the operator to choose - unlike the
        // standalone app, where order and flight are the two pickers.
        //
        // SHOWN THROUGH THE ASSOCIATION (order.order_number, not order_ID),
        // and that is deliberate rather than cosmetic. A path through an
        // association renders read-only AND renders the readable value, so
        // this gets display mode without the @Common.FieldControl: #ReadOnly
        // that would break the create - see the note on the order field
        // below for what that annotation does to a deep insert.
        FieldGroup#AircraftOrder: {
            Data: [
                { Value: order.order_number,   Label: 'Fuel Order' },
                { Value: flight.flight_number, Label: 'Flight' },
                { Value: flight.flight_date,   Label: 'Flight Date' },
                { Value: aircraft_reg,         ![@UI.Importance]: #High }
            ]
        },

        // Same field set as DeliveryService.FuelDeliveries' #DeliveryDetails
        // (delivery-fiori-annotations.cds) - identical create screen either
        // way. aircraft_reg/flight_number live in #AircraftOrder above now,
        // not duplicated here.
        FieldGroup#DeliveryDetails: {
            Label: 'Delivery Details',
            Data: [
                { Value: delivery_number, Label: 'Delivery Number' },
                { Value: delivery_date, Label: 'Delivery Date' },
                { Value: delivery_time, Label: 'Delivery Time' },
                { Value: delivered_quantity, Label: 'Delivered Quantity' },
            { Value: delivered_quantity_cv, Label: 'Delivered Quantity (carrier)' },
                { Value: uom_code, Label: 'Unit of Measure' },
                { Value: delivery_method, Label: 'Delivery Method' },
                { Value: vehicle_id, Label: 'Vehicle ID' },
                { Value: driver_name, Label: 'Driver Name' },
                { Value: status, Label: 'Status' },
                // WP-33
                { Value: refuel_start_utc, Label: 'Refuel Start (UTC)' },
                { Value: refuel_end_utc, Label: 'Refuel End (UTC)' },
                { Value: refuel_complete, Label: 'Refuel Complete' }
            ]
        },

        FieldGroup#QualityMeasurements: {
            Label: 'Quality Measurements',
            Data: [
                { Value: temperature, Label: 'Temperature (C)' },
                { Value: density, Label: 'Density (kg/L)' },
                { Value: temperature_corrected_qty, Label: 'Temperature Corrected Qty' },
            { Value: temperature_corrected_qty_cv, Label: 'Temperature Corrected Qty (carrier)' }
            ]
        },

        // WP-12 / decision B5. The FQIS belongs to the aircraft, so it belongs
        // to the refuelling event: one pair per event however many bowsers
        // were used. Kilograms unconditionally - a gauge reports mass.
        FieldGroup#AircraftGauge: {
            Label: 'Aircraft Gauge (FOB)',
            Data: [
                { Value: fob_source, Label: 'Reading Source' },
                // Two arrival readings, not one. Ground time sits between
                // them, so they are shown together or the difference between
                // them looks like an error rather than a measurement.
                { Value: fob_before_cm, Label: 'FOB Before Uplift' },
                { Value: fob_after_cm, Label: 'FOB After Uplift' },
                { Value: fob_delta_cm, Label: 'FOB Uplift' }
            ]
        },

         // VARIANCE - the flight-level comparison, in its own section.
        // Identical to DeliveryService.FuelDeliveries' #FlightVariance, field
        // for field; the reasoning for keeping it out of #Reconciliation above
        // is written out there.
        FieldGroup#FlightVariance: {
            Label: 'Variance',
            Data: [
                {
                    Value: flight_variance_status,
                    Label: 'Flight Variance Status',
                    Criticality: { $edmJson: { $If: [
                        { $Eq: [{ $Path: 'flight_variance_status' }, 'RECONCILED'] }, 3,
                        { $If: [ { $Eq: [{ $Path: 'flight_variance_status' }, 'VARIANCE'] }, 1, 2 ] } ] } }
                },
                { Value: flight_variance_cm,  Label: 'Flight Variance' },
                { Value: flight_delivered_cm, Label: 'Total Delivered, Flight' },
                { Value: flight_metered_cm,   Label: 'Total Metered, Flight' },
                { Value: flight_tolerance_cm, Label: 'Tolerance' }
            ]
        },

        // #Signatures, #S4HANAReferences and #Variance removed together with
        // their facets, on both delivery screens. The fields themselves stay
        // on the entity and keep their labels below - they are still read by
        // the signature capture action and the reconciliation.
    }
);

// Field-level annotations for FuelDeliveries
annotate FuelOrderService.FuelDeliveries with {
    // WP-33
    refuel_start_utc             @title: 'Refuel Start (UTC)';
    refuel_end_utc               @title: 'Refuel End (UTC)';
    refuel_complete              @title: 'Refuel Complete';
    ID                  @UI.Hidden;
    // FieldControl BESIDE Core.Computed, not instead of it. Core.Computed
    // stops draftActivate demanding a value the server has not written yet;
    // it does NOT take the asterisk off the field, because the @mandatory on
    // FUEL_DELIVERIES.delivery_number still renders one. The grid therefore
    // showed "Delivery Number *" on a field only the server ever fills.
    delivery_number     @title: 'Delivery Number' @Core.Computed
                        @Common.FieldControl: #ReadOnly;
    flight_number       @title: 'Flight' @Common.FieldControl: #ReadOnly;
    // Display-only and derived, never typed - see the same field on
    // DeliveryService.FuelDeliveries for why (REQ-FL-010's join key).
    // Read-only is safe on THIS field where it is not on order: a
    // before-handler writes it, and those run after CAP strips read-only
    // fields from the inbound payload.
    aircraft_reg        @title: 'Aircraft Registration' @Common.FieldControl: #ReadOnly;
    delivery_date       @title: 'Delivery Date' @mandatory;
    delivery_time       @title: 'Delivery Time' @mandatory;
    // Derived from the gauge - see the note on the standalone copy.
    delivered_quantity  @title: 'Delivered Qty (kg)'
                        @Core.Computed @Common.FieldControl: #ReadOnly;
    temperature         @title: 'Temperature (C)';
    density             @title: 'Density (kg/L)';
    temperature_corrected_qty @title: 'Corrected Qty (kg)';
    vehicle_id          @title: 'Vehicle ID';
    driver_name         @title: 'Driver Name';
    pilot_name          @title: 'Pilot Name';
    ground_crew_name    @title: 'Ground Crew';
    // WP-31 step 3. The READERS moved to the documents; the labels on the old
    // fields STAY until step 4 removes the fields themselves.
    //
    // Dropping them early looked like a useful signal and was a regression:
    // the fields are still exposed through the projection, so an unlabelled
    // one renders its technical name to a user. WP-UI-02's harness caught it.
    // A field that is still visible still needs a label, whatever the plan
    // for it is.
    signature_pilot_document @title: 'Pilot Signature';
    signature_crew_document  @title: 'Ground Crew Signature';
    gauge_before_document    @title: 'Gauge Before';
    gauge_after_document     @title: 'Gauge After';
    s4_gr_number        @title: 'GR Number' @Common.FieldControl: #ReadOnly;
    s4_gr_year          @title: 'GR Year' @Common.FieldControl: #ReadOnly;
    s4_gr_item          @title: 'GR Item' @Common.FieldControl: #ReadOnly;
    status              @title: 'Status';
    quantity_variance   @title: 'Variance (kg)' @Common.FieldControl: #ReadOnly;
    variance_percentage @title: 'Variance (%)' @Common.FieldControl: #ReadOnly;
    variance_flag       @title: 'Variance Flag' @Common.FieldControl: #ReadOnly;
    variance_reason     @title: 'Variance Reason' @UI.MultiLineText;

    // NOT marked FieldControl:ReadOnly or Core.Computed, despite being fixed
    // by the nav-property path and never user-edited here. EMPIRICALLY:
    // either annotation makes CAP's generic handler strip order_ID from a
    // deep-insert via .../FuelOrders(id)/deliveries entirely - the framework
    // needs to write this association from the nav context on create, and a
    // "read-only" marking blocks that write same as a real one, leaving
    // order_ID null and the create's read-back returning 204 with an empty
    // body (which the Fiori Elements frontend then renders as "Invalid
    // resource path"). No ValueList/F4 is offered on this field in this
    // service, so there is no UI affordance to edit it even though it is not
    // formally locked.
    order @(
        Common: {
            Label: 'Fuel Order',
            Text: order.order_number,
            TextArrangement: #TextOnly
        }
    );

    flight @(
        Common: {
            Label: 'Flight',
            Text: flight.flight_number,
            TextArrangement: #TextOnly
        }
    );
};

// ============================================================================
// FUEL TICKETS - Line Item in Order Detail
// ============================================================================

// Matches TicketService.FuelTickets' equivalent (ticket-fiori-annotations.cds)
// exactly. order_ID doesn't actually change here after row creation (it's
// fixed by composition), but populateTicketFromOrder in order-service.js
// still runs on the row's own first CREATE - this is what tells the UI to
// display what it derived, same mechanism, for consistency.
annotate FuelOrderService.FuelTickets with @(
    Common.SideEffects #OrderPicked: {
        SourceProperties : [order_ID],
        // All quoted - see the note on FuelDeliveries' copy above.
        TargetProperties : ['flight_ID', 'flight/flight_number', 'flight/flight_date',
                            'flight_number', 'aircraft_reg', 'uom_code', 'supplier_ticket_ref', 'currency_code']
    },
    // Matches TicketService.FuelTickets' #AmountInputs.
    Common.SideEffects #AmountInputs: {
        SourceProperties : [rate_per_litre, meter_start, meter_end, quantity],
        TargetProperties : ['quantity_metered', 'quantity_kg', 'total_amount']
    },
    Common.SideEffects #UomChanged: {
        SourceProperties : [uom_code],
        TargetProperties : ['densityFieldControl', 'density_value', 'density_uom', 'quantity_kg']
    }
);

annotate FuelOrderService.FuelTickets with @(
    UI: {
        HeaderInfo: {
            TypeName       : 'Fuel Ticket',
            TypeNamePlural : 'Fuel Tickets',
            Title          : { Value: ticket_number },
            Description    : { Value: status }
        },

        LineItem: [
            { Value: ticket_number, Label: 'Ticket Number', ![@UI.Importance]: #High },
            { Value: internal_number, Label: 'Internal Number', ![@UI.Importance]: #Medium },
            { Value: aircraft_reg, Label: 'Aircraft Reg', ![@UI.Importance]: #High },
            { Value: flight_number, Label: 'Flight', ![@UI.Importance]: #High },
            { Value: flight_date, Label: 'Flight Date', ![@UI.Importance]: #Medium },
            // WP-11/WP-12: the claimed figure and the metered figure are
            // different numbers and both carry a unit. @Measures.Unit puts
            // uom_code against each rather than in a column of its own,
            // several positions away.
            { Value: quantity, Label: 'Claimed Quantity', ![@UI.Importance]: #High },
            { Value: quantity_cv, Label: 'Claimed Quantity (carrier)', ![@UI.Importance]: #High },
            { Value: quantity_metered, Label: 'Metered', ![@UI.Importance]: #High },
            { Value: quantity_metered_cv, Label: 'Metered (carrier)', ![@UI.Importance]: #High },
            { Value: quantity_cm, Label: 'Mass', ![@UI.Importance]: #High },
            { Value: delivery_timestamp, Label: 'Delivery Time', ![@UI.Importance]: #Medium },
            {
                Value: status,
                Label: 'Status',
                // WP-UI-01: was `Criticality: statusCriticality`, which names
                // an element FuelOrderService.FuelTickets does not have — the
                // virtual exists only on TicketService.FuelTickets. The
                // compiler accepted it and the column rendered with no
                // criticality at all. Expressed here instead, so it does not
                // depend on a virtual that is not there.
                Criticality: { $edmJson: { $If: [
                    { $Eq: [{ $Path: 'status' }, 'Rejected'] }, 1,
                    { $If: [ { $In: [{ $Path: 'status' }, ['Verified', 'Closed', 'Attached']] }, 3, 0 ] } ] } },
                ![@UI.Importance]: #High
            },
            // WP-10 / decision A1. UNMATCHED is not an error - it is a ticket
            // awaiting attachment, with an owner and an age - but it is the
            // state somebody has to act on, so it reads negative.
            {
                Value: match_status,
                Label: 'Match Status',
                Criticality: { $edmJson: { $If: [
                    { $Eq: [{ $Path: 'match_status' }, 'MATCHED'] }, 3,
                    { $If: [ { $Eq: [{ $Path: 'match_status' }, 'UNMATCHED'] }, 1, 2 ] } ] } },
                ![@UI.Importance]: #High
            },
            { Value: verified_by, Label: 'Verified By', ![@UI.Importance]: #Low },
            { Value: verified_at, Label: 'Verified At', ![@UI.Importance]: #Low }
            // No toolbar DataField here. The button-based intent navigation
            // was found to resolve the wrong row's context in nested/
            // CollectionFacet-wrapped embeds (returns zero or wrong results).
            // Replaced with a field-level @Common.SemanticObject link on
            // ticket_number below - test case for this pattern.
        ],

        SelectionFields: [
            delivery_timestamp,
            aircraft_reg,
            status,
            match_status
        ],

        // Matches TicketService.FuelTickets' create screen, which has this
        // same compact status strip already.
        HeaderFacets: [
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#TicketStatus', Label: 'Status' }
        ],

        Facets: [
            // FIRST, matching TicketService.FuelTickets' create screen
            // exactly (ticket-fiori-annotations.cds): order/flight/aircraft
            // together, ahead of the ticket's own details. Here the order is
            // already known (composition child of the order being edited),
            // so all three render read-only rather than as an F4 pick.
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'OrderFlight',
                Target : '@UI.FieldGroup#OrderFlight',
                Label  : 'Fuel Order & Flight'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#TicketDetails',
                Label  : 'Ticket Details'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#Measurement',
                Label  : 'Meter and Density'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'Pricing',
                Target : '@UI.FieldGroup#Pricing',
                Label  : 'Rate & Amount'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                Target : '@UI.FieldGroup#Verification',
                Label  : 'Verification'
            },
            // The delivery is where the ticket's mass is reconciled against
            // the gauge. The order and aircraft drill-ins that used to sit
            // beside this were removed - redundant with the Fuel Order &
            // Flight facet above, which already shows both.
        ],

        // Order, flight and aircraft together - all three read-only here,
        // auto-populated the moment order_ID is known (populateTicketFromOrder
        // in order-service.js), which for a ticket added inline is immediately,
        // from the parent nav path.
        // order shown through the association rather than as order_ID: a
        // path renders read-only AND renders the order number instead of the
        // GUID, which is what order_ID showed in edit mode. The read-only
        // annotation that would otherwise do this breaks the deep insert -
        // see the note on the order field below.
        FieldGroup#OrderFlight: {
            Label: 'Fuel Order & Flight',
            Data: [
                { Value: order.order_number,   Label: 'Fuel Order' },
                { Value: flight.flight_number, Label: 'Flight', ![@UI.Importance]: #High },
                { Value: flight.flight_date,   Label: 'Flight Date' },
                { Value: aircraft_reg,         ![@UI.Importance]: #Medium }
            ]
        },

        FieldGroup#TicketDetails: {
            Label: 'Ticket Details',
            Data: [
                { Value: ticket_number, Label: 'Ticket Number' },
                { Value: internal_number, Label: 'Internal Number' },
                { Value: quantity, Label: 'Claimed Quantity' },
            { Value: quantity_cv, Label: 'Claimed Quantity (carrier)' },
                { Value: uom_code, Label: 'Unit of Measure' },
                { Value: delivery_timestamp, Label: 'Delivery Time' },
                // WHICH DELIVERY THIS TICKET BELONGS TO. The first ticket of a
                // flight raises its own and needs neither field; a later one
                // picks a delivery of the same flight or ticks for another,
                // and the checkbox wins over the dropdown.
                { Value: delivery_ID, Label: 'Fuel Delivery' },
                { Value: create_new_delivery, Label: 'Create new delivery for this ticket' },
                { Value: supplier_ticket_ref, Label: 'Supplier Reference' },
                { Value: ticket_source, Label: 'Ticket Source (IATA-04)' },
            // UI-B-03. Beside ticket_source, never replacing it - that field
            // is IATA-04's one-character code and belongs to an external
            // standard. This one says how the VALUES were obtained.
            { Value: ticket_capture_source, Label: 'Capture Source', ![@UI.Importance]: #Medium },
                { Value: status, Label: 'Status' },
                { Value: match_status, Label: 'Match Status' }
            ]
        },

        // WP-12 / decisions B5 and B6. Store as metered, derive canonical.
        // The as-metered figures come first because they are what the
        // supplier invoices and what a dispute is about; quantity_kg is
        // derived from them and sits after, not instead of them.
        FieldGroup#Measurement: {
            Label: 'Meter and Density',
            Data: [
                { Value: meter_start, Label: 'Meter Start' },
                { Value: meter_end, Label: 'Meter End' },
                { Value: quantity_metered, Label: 'Metered Quantity' },
            { Value: quantity_metered_cv, Label: 'Metered Quantity (carrier)' },
                { Value: quantity_flag, Label: 'Gross or Net' },
                // Density is per uom_code, which is why density_uom sits
                // beside it: 0.8020 KGL and 802.0 KGM are the same fuel.
                { Value: density_value, Label: 'Density' },
                { Value: density_basis, Label: 'Density Basis' },
                { Value: density_temp_c, Label: 'Density Temperature (C)' },
                { Value: quantity_cm, Label: 'Canonical Mass' },
                { Value: batch_coa_ref, Label: 'Certificate of Analysis' },
                // WP-33
                { Value: vehicle_id, Label: 'Vehicle' },
                { Value: meter_serial, Label: 'Meter Serial' },
                { Value: meter_calibration_cert, Label: 'Calibration Certificate No' },
                { Value: meter_calibration_valid_to, Label: 'Calibration Valid Until' }
            ]
        },

        // Same group as TicketService.FuelTickets' #Pricing - identical
        // screen either way.
        FieldGroup#Pricing: {
            Label: 'Rate & Amount',
            Data: [
                { Value: rate_per_litre },
                { Value: total_amount }
            ]
        },

        FieldGroup#Verification: {
            Label: 'Verification',
            Data: [
                { Value: verified_by, Label: 'Verified By' },
                { Value: verified_at, Label: 'Verified At' }
            ]
        },

        FieldGroup#TicketStatus: {
            Data: [
                { Value: status },
                { Value: match_status }
            ]
        }
    }
);

// Field-level annotations for FuelTickets
// ============================================================================
// UI-B-03 / WP-31. SourceDocuments had fourteen labelled fields and no screen
// at all - the entity was reachable and rendered nothing but keys.
//
// ocr_raw is deliberately NOT in the LineItem. It is audit-only, never read
// downstream, and a column of raw OCR output invites somebody to read it as
// the value. It sits on the object page where its label says what it is.
// ============================================================================
annotate FuelOrderService.SourceDocuments with @(
    UI: {
        HeaderInfo: {
            TypeName       : 'Source Document',
            TypeNamePlural : 'Source Documents',
            Title          : { Value: document_type },
            Description    : { Value: image_uri }
        },
        SelectionFields: [ document_type, ocr_status, capture_method, capture_station ],
        LineItem: [
            { Value: document_type,   Label: 'Type',            ![@UI.Importance]: #High },
            { Value: ocr_status,      Label: 'OCR Status',      ![@UI.Importance]: #High },
            // A READ with no confirmer is a number nobody has looked at, and
            // must not render like a confirmed one. Both columns, side by side.
            { Value: ocr_confidence,  Label: 'Confidence',      ![@UI.Importance]: #High },
            { Value: confirmed_by,    Label: 'Confirmed By',    ![@UI.Importance]: #High },
            { Value: captured_by,     Label: 'Captured By',     ![@UI.Importance]: #Medium },
            { Value: captured_at,     Label: 'Captured At',     ![@UI.Importance]: #Medium },
            { Value: capture_station, Label: 'Station',         ![@UI.Importance]: #Medium },
            { Value: capture_method,  Label: 'Method',          ![@UI.Importance]: #Low }
        ],
        HeaderFacets: [
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Capture',      Label: 'Capture' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Confirmation', Label: 'Confirmation' }
        ],
        Facets: [
            { $Type: 'UI.ReferenceFacet', ID: 'Evidence',     Target: '@UI.FieldGroup#Evidence',     Label: 'The Image' },
            { $Type: 'UI.ReferenceFacet', ID: 'OcrResult',    Target: '@UI.FieldGroup#OcrResult',    Label: 'OCR Result' },
            { $Type: 'UI.ReferenceFacet', ID: 'CaptureWhere', Target: '@UI.FieldGroup#CaptureWhere', Label: 'Where and How' }
        ],
        FieldGroup #Capture: {
            Data: [ { Value: captured_by, Label: 'Captured By' }, { Value: captured_at, Label: 'Captured At' } ]
        },
        FieldGroup #Confirmation: {
            Data: [ { Value: confirmed_by, Label: 'Confirmed By' }, { Value: confirmed_at, Label: 'Confirmed At' } ]
        },
        FieldGroup #Evidence: {
            Data: [
                { Value: image_uri,  Label: 'Image URI' },
                // The hash is what proves WHICH image the row referred to. A
                // URI can be repointed; a hash cannot be talked out of.
                { Value: image_hash, Label: 'Image Hash' }
            ]
        },
        FieldGroup #OcrResult: {
            Data: [
                { Value: ocr_status,     Label: 'OCR Status' },
                { Value: ocr_confidence, Label: 'Confidence' },
                { Value: ocr_engine,     Label: 'Engine' },
                { Value: ocr_raw,        Label: 'Raw Output (audit only)' }
            ]
        },
        FieldGroup #CaptureWhere: {
            Data: [
                { Value: capture_method,   Label: 'Capture Method' },
                { Value: capture_station,  Label: 'Station' },
                { Value: capture_location, Label: 'GPS / Location' }
            ]
        }
    }
);

// WP-31. The evidence layer's own labels. Not covered by WP-UI-02's four
// entities, but an unpoliced instance of a defect is still the defect.
annotate FuelOrderService.SourceDocuments with {
    ID               @UI.Hidden;
    document_type    @title: 'Document Type';
    image_uri        @title: 'Image';
    image_hash       @title: 'Image Hash'       @Common.FieldControl: #ReadOnly;
    capture_method   @title: 'Capture Method';
    captured_by      @title: 'Captured By';
    captured_at      @title: 'Captured At';
    capture_station  @title: 'Station';
    capture_location @title: 'Capture Location';
    ocr_status       @title: 'OCR Status';
    ocr_confidence   @title: 'OCR Confidence';
    ocr_engine       @title: 'OCR Engine';
    ocr_raw          @title: 'Raw OCR Output'   @Common.FieldControl: #ReadOnly;
    confirmed_by     @title: 'Confirmed By';
    confirmed_at     @title: 'Confirmed At';
}

annotate FuelOrderService.FuelTickets with {
    // WP-33
    // #ReadOnly for two reasons: derived from the picked flight, and without
    // it the column inherits FLIGHT_SCHEDULE.flight_date's @mandatory and
    // paints an asterisk on a field nobody can type into.
    flight_date                  @title: 'Flight Date' @Common.FieldControl: #ReadOnly;
    vehicle_id                   @title: 'Vehicle';
    // TITLED ON THIS PROJECTION TOO. ticket-fiori-annotations.cds titles them
    // on TicketService.FuelTickets; a projection in another service does not
    // inherit that, and the two were rendering their technical names here.
    meter_calibration_cert       @title: 'Calibration Certificate No';
    meter_calibration_valid_to   @title: 'Calibration Valid Until';
    meter_serial                 @title: 'Meter Serial';
    // WP-31. On the ASSOCIATION, because CAP propagates it to the generated
    // foreign key - ticket_document_ID takes its label from here. Labelling
    // the FK directly is what WP-33 got wrong.
    ticket_document              @title: 'Ticket Image';
    meter_document               @title: 'Meter Image';
    ticket_capture_source        @title: 'Capture Source';
    ID                  @UI.Hidden;
    // Field-level cross-app link (test case). Renders ticket_number as a
    // clickable link, no toolbar button. Row context is whichever record
    // this field is actually bound to, sidestepping the context-resolution
    // bug seen with the table-level DataFieldForIntentBasedNavigation.
    ticket_number       @title: 'Ticket Number' @mandatory
                        @Common.SemanticObject: 'fueltickets'
                        @Common.SemanticObjectMapping: [
                            { LocalProperty: ID,           SemanticObjectProperty: 'ID' },
                            { LocalProperty: flight_number, SemanticObjectProperty: 'flight_number' }
                        ];
    internal_number     @title: 'Fuel Ticket ID' @Common.FieldControl: #ReadOnly;
    // Read-only here: the order is already known (this ticket is being
    // added inline to it), unlike TicketService's standalone create screen
    // where order is the first, explicit F4 pick. Same three fields, same
    // auto-population hook - just no picker needed on this side.
    //
    // order_ID itself is NOT annotated here - the compiler does not see it
    // as an element at this point in the file ("has no element order_ID";
    // CDS synthesizes the FK later than this block is resolved). Label and
    // FieldControl are set on the "order" association instead, further down
    // this file, and CDS propagates both onto order_ID from there.
    aircraft_reg        @title: 'Aircraft Reg' @Common.FieldControl: #ReadOnly;
    flight_number       @title: 'Flight' @Common.FieldControl: #ReadOnly;
    quantity            @title: 'Quantity (kg)' @mandatory;
    uom_code            @title: 'UoM';
    delivery_timestamp  @title: 'Delivery Time' @mandatory;
    supplier_ticket_ref @title: 'Supplier Reference';
    status              @title: 'Status';
    verified_by         @title: 'Verified By' @Common.FieldControl: #ReadOnly;
    verified_at         @title: 'Verified At' @Common.FieldControl: #ReadOnly;
};

// ============================================================================
// FLIGHT SCHEDULE - Read-only reference data
// ============================================================================

annotate FuelOrderService.FlightSchedule with @(
    UI: {
        HeaderInfo: {
            TypeName       : 'Flight Detail',
            TypeNamePlural : 'Flight Details',
            Title          : { Value: flight_number },
            Description    : { Value: flight_date }
        },

        LineItem: [
            // UI-B-03. ENR452: immutable through a tail swap, which is what
            // makes it the join key rather than flight_number + date.
            { Value: flight_leg_id, Label: 'Flight Leg ID', ![@UI.Importance]: #Medium },
            { Value: flight_number, Label: 'Flight Number' },
            { Value: flight_date, Label: 'Flight Date' },
            { Value: aircraft_type, Label: 'Aircraft Type' },
            { Value: aircraft_reg, Label: 'Registration' },
            { Value: origin_airport, Label: 'Origin' },
            { Value: destination_airport, Label: 'Destination' },
            { Value: scheduled_departure, Label: 'Departure' },
            { Value: scheduled_arrival, Label: 'Arrival' },
            { Value: status, Label: 'Status' }
        ],

        // ====================================================================
        // This entity had a list and NO OBJECT PAGE SECTIONS AT ALL - opening
        // a flight showed a header and nothing else.
        //
        // Both facets are LISTS. A flight can raise several orders and carry
        // several dispatch plans, and the versioning fields only mean anything
        // when the plans are seen together: v1 SUPERSEDED above v2 ACTIVE is
        // the story, and one row cannot tell it.
        // ====================================================================
        Facets: [
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'FlightOrders',
                Target : 'orders/@UI.LineItem',
                Label  : 'Fuel Orders'
            },
            {
                // THE CREATE BUTTON GOES HERE, NOT ON THE ORDER LIST.
                //
                // A create form on the order list asks a person to type the
                // flight, the date and the station - all three of which this
                // page already knows, and any of which they can get wrong.
                // Bound to the flight, none of them is typed.
                //
                // On the DISPATCH section rather than the Fuel Orders section
                // because the plan is what the order answers: the quantity
                // defaults from the plan's required uplift, and the variance
                // reason is measured against it. The order is a consequence
                // of the plan, so the button belongs beside the plan.
                //
                // A CollectionFacet so the action sits under the same heading
                // as the table - a LineItem toolbar action must bind the
                // table's own entity, and this one binds the FLIGHT.
                ID     : 'FlightDispatchPlans',
                Label  : 'Operational Flight Plans',
                $Type  : 'UI.CollectionFacet',
                Facets : [
                    { $Type: 'UI.ReferenceFacet', ID: 'RaiseOrder',
                      Target: '@UI.FieldGroup#RaiseOrder' },
                    { $Type: 'UI.ReferenceFacet', ID: 'DispatchPlanRows',
                      Target: 'dispatches/@UI.LineItem' }
                ]
            }
        ]
    }
);

annotate FuelOrderService.FuelOrders with {
    order_type               @title: 'Order Type'
                             @Common.QuickInfo: 'ORIGINAL, or AMENDMENT or INCREMENTAL to an earlier order, or TANKERING. Declared as an enum and NOT enforced by the model - D25, 79 enum-typed elements and zero with @assert.range - so the creation handler is what rejects a bad value.';
    planned_quantity_kg      @title: 'Planned Quantity (kg)'
                             @Common.QuickInfo: 'The plan''s required uplift at the moment this order was raised, COPIED rather than resolved: a plan can be superseded, and the order must keep the figure it was actually compared against. Blank where the plan carried none.';
    quantity_variance_reason @title: 'Variance Reason'
                             @Common.QuickInfo: 'Why the ordered quantity differs from the planned figure. Required when the two differ, refused when they match, and absent entirely where the plan carries no figure to differ from.';
};

annotate FuelOrderService.FlightSchedule with @(
    UI.FieldGroup #RaiseOrder: {
        Data: [
            {
                $Type  : 'UI.DataFieldForAction',
                Action : 'FuelOrderService.createFuelOrder',
                Label  : 'Raise Fuel Order'
            }
        ]
    }
);

annotate FuelOrderService.FlightSchedule with {
    ID                   @UI.Hidden;
    // READ-ONLY HERE, AND THAT IS ABOUT THE TICKET SCREEN, NOT THIS ONE.
    // Both fields are @mandatory on FLIGHT_SCHEDULE, and a ticket or
    // delivery that displays them through its `flight` association inherits
    // that: the Fuel Order & Flight panel rendered "Flight *" and "Flight
    // Date *" as REQUIRED fields the operator had no way to fill, because
    // they are derived from the order. The entity is already @readonly in
    // this service, so saying so per field takes the asterisk off without
    // changing what anyone can edit.
    flight_number        @title: 'Flight Number' @Common.FieldControl: #ReadOnly;
    flight_date          @title: 'Flight Date'   @Common.FieldControl: #ReadOnly;
    aircraft_type        @title: 'Aircraft Type';
    aircraft_reg         @title: 'Registration';
    origin_airport       @title: 'Origin';
    destination_airport  @title: 'Destination';
    scheduled_departure  @title: 'Departure';
    scheduled_arrival    @title: 'Arrival';
    status               @title: 'Status';
};

// ============================================================================
// FLIGHT DISPATCHES - List Report + Object Page
// ============================================================================

// A DISPATCH PLAN IS NOT DELETED. It is what the dispatcher released, and
// the uplift, the order variance and the burn comparison all read it; a plan
// that can be removed takes their basis with it and leaves figures that
// cannot be explained. Superseded plans arrive as new versions.
annotate FuelOrderService.FlightDispatches with @(
    Capabilities.DeleteRestrictions: { Deletable: false }
);

annotate FuelOrderService.FlightDispatches with @(
    UI: {
        // --- Header Info ---
        HeaderInfo: {
            TypeName       : 'Flight Dispatch',
            TypeNamePlural : 'Flight Dispatches',
            Title          : { Value: dispatch_order_id },
            Description    : { Value: flight_number }
        },

        // --- Filter Bar ---
        // DISPATCH SOURCE AND VERSION SOURCE ARE NOT FILTERS. Removed 1 Oct
        // 2026: both describe how a row ARRIVED rather than what it is about,
        // and nobody narrows a worklist by provenance.
        SelectionFields: [
            flight_number,
            flight_date,
            tail_number,
            plan_status
        ],

        // --- List Report Table ---
        LineItem: [
            { Value: dispatch_order_id, Label: 'Dispatch Order ID', ![@UI.Importance]: #High },
            { Value: flight_number, Label: 'Flight', ![@UI.Importance]: #High },
            { Value: flight_date, Label: 'Flight Date', ![@UI.Importance]: #High },
            { Value: tail_number, Label: 'Tail Number', ![@UI.Importance]: #High },
            { Value: atd, Label: 'ATD', ![@UI.Importance]: #Medium },
            { Value: ata, Label: 'ATA', ![@UI.Importance]: #Low },
            { Value: dispatch_qty_cm, Label: 'Dispatch Qty', ![@UI.Importance]: #High },
            // UI-B-03: the two figures the whole plan resolves to, in the list
            // rather than one level down.
            { Value: block_fuel_cm, Label: 'Total Fuel Requirement', ![@UI.Importance]: #High },
            { Value: required_uplift_cm, Label: 'Required Uplift', ![@UI.Importance]: #High },
            { Value: rob_departure_cm, Label: 'Plan FOB (Pre-fueling)', ![@UI.Importance]: #Medium },
            { Value: payload_cm, Label: 'Payload', ![@UI.Importance]: #Medium },
            { Value: dispatch_source, Label: 'Source', ![@UI.Importance]: #Medium },
            { Value: dispatch_timestamp, Label: 'Dispatch Time', ![@UI.Importance]: #Low },
            // THE ROUTE THE PLAN IS FOR. Read through the flight rather than
            // copied: FLIGHT_DISPATCH carries the flight number and date but
            // never the airports, so the list could say which flight without
            // saying where it goes.
            { Value: flight_schedule.origin_airport, Label: 'Origin', ![@UI.Importance]: #High },
            { Value: flight_schedule.destination_airport, Label: 'Destination', ![@UI.Importance]: #High }
            // UPLOAD DISPATCH DATA IS NOT ON THIS SCREEN - withdrawn 1 Oct
            // 2026 for the reason the flight schedule upload was. The action
            // remains on FuelOrderService for the interface.
        ],

        // --- Default Sort ---
        PresentationVariant: {
            SortOrder: [
                { Property: flight_date, Descending: true },
                { Property: flight_number, Descending: false }
            ],
            Visualizations: [
                '@UI.LineItem'
            ]
        },

        // --- Object Page Header Facets ---
        HeaderFacets: [
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#DispatchStatus', Label: 'Dispatch Info' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#DispatchQuantities', Label: 'Quantities' }
        ],

        FieldGroup #DispatchStatus: {
            Data: [
                { Value: dispatch_source, Label: 'Source' },
                { Value: dispatch_timestamp, Label: 'Dispatch Time' }
            ]
        },

        FieldGroup #DispatchQuantities: {
            Data: [
                { Value: dispatch_qty_cm, Label: 'Dispatch Qty' },
                { Value: rob_departure_cm, Label: 'Plan FOB (Pre-fueling)' },
                { Value: payload_cm, Label: 'Payload' }
            ]
        },

        // --- Object Page Sections ---
        Facets: [
            {
                $Type  : 'UI.CollectionFacet',
                ID     : 'DispatchIdentification',
                Label  : 'Dispatch Identification',
                Facets : [
                    { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#DispatchID', Label: 'Identification' }
                ]
            },
            {
                $Type  : 'UI.CollectionFacet',
                ID     : 'AircraftCrew',
                Label  : 'Aircraft & Crew',
                Facets : [
                    { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#AircraftCrew', Label: 'Aircraft & Crew' }
                ]
            },
            {
                $Type  : 'UI.CollectionFacet',
                ID     : 'TimingSection',
                Label  : 'Timing',
                Facets : [
                    { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#DispatchTiming', Label: 'Timing' }
                ]
            },
            {
                $Type  : 'UI.CollectionFacet',
                ID     : 'QuantitiesSection',
                Label  : 'Quantities',
                Facets : [
                    { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#DispatchQty', Label: 'Quantities' }
                ]
            },
            {
                $Type  : 'UI.CollectionFacet',
                ID     : 'FlightDataSection',
                Label  : 'Flight Data',
                Facets : [
                    { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#FlightData', Label: 'Flight Data' }
                ]
            },
            // ================================================================
            // UI-B-03. THE REGULATED STACK AND THE PLAN VERSION.
            //
            // Seventeen fields carried a @title and no placement, so this
            // screen was blank exactly where the fuel plan belongs. The stack
            // is the reason FLIGHT_DISPATCH exists.
            //
            // Order follows the regulation rather than the schema: trip,
            // contingency, alternate, final reserve, taxi, then the two
            // discretionary terms, then the total they sum to. A reader
            // checking the arithmetic reads down the column.
            // ================================================================
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'RegulatedStack',
                Target : '@UI.FieldGroup#RegulatedStack',
                Label  : 'Regulated Fuel Stack'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'PlanVersion',
                Target : '@UI.FieldGroup#PlanVersion',
                Label  : 'Plan Version'
            },
            // The order this plan belongs to. A to-one association on the same
            // service, which is what a ReferenceFacet needs.
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'DispatchOrder',
                Target : 'fuel_order/@UI.FieldGroup#OrderDetails',
                Label  : 'Fuel Order'
            },
            {
                $Type  : 'UI.ReferenceFacet',
                ID     : 'DispatchAdmin',
                Target : '@UI.FieldGroup#DispatchAdmin',
                Label  : 'Administration'
            }
        ],

        FieldGroup #RegulatedStack: {
            Data: [
                // The two figures the required uplift is the difference of. On the
                // fuel order page this section is the whole of the plan a
                // person sees, and an uplift without them is an assertion.
                { Value: dispatch_qty_cm,     Label: 'Dispatch Quantity', ![@UI.Importance]: #High },
                { Value: rob_departure_cm,    Label: 'FOB at Departure',  ![@UI.Importance]: #High },
                { Value: trip_fuel_cm,        Label: 'Trip Fuel',        ![@UI.Importance]: #High },
                { Value: contingency_fuel_cm, Label: 'Contingency',      ![@UI.Importance]: #High },
                { Value: alternate_fuel_cm,   Label: 'Alternate',        ![@UI.Importance]: #High },
                { Value: final_reserve_cm,    Label: 'Final Reserve',    ![@UI.Importance]: #High },
                { Value: taxi_fuel_cm,        Label: 'Taxi',             ![@UI.Importance]: #Medium },
                { Value: additional_fuel_cm,  Label: 'Additional',       ![@UI.Importance]: #Medium },
                { Value: extra_fuel_cm,       Label: 'Extra',            ![@UI.Importance]: #Medium },
                { Value: block_fuel_cm,       Label: 'Total Fuel Requirement',       ![@UI.Importance]: #High },
                { Value: required_uplift_cm,  Label: 'Required Uplift',  ![@UI.Importance]: #High }
            ]
        },

        FieldGroup #PlanVersion: {
            Data: [
                { Value: plan_group_id,       Label: 'Plan Family',           ![@UI.Importance]: #High },
                { Value: plan_version,        Label: 'Version',               ![@UI.Importance]: #High },
                { Value: plan_status,         Label: 'Status',                ![@UI.Importance]: #High },
                // Load-bearing: where the version is ASSIGNED on receipt a gap
                // cannot be detected at all, so version_gap_flag = false is
                // ambiguous without it.
                { Value: plan_version_source, Label: 'Version Source',        ![@UI.Importance]: #High },
                { Value: version_gap_flag,    Label: 'Version Gap',           ![@UI.Importance]: #Medium },
                { Value: versions_skipped,    Label: 'Versions Skipped',      ![@UI.Importance]: #Medium }
            ]
        },

        // --- Field Groups ---
        FieldGroup #DispatchID: {
            Data: [
                { Value: dispatch_order_id, Label: 'Dispatch Order ID' },
                { Value: flight_number, Label: 'Flight Number' },
                { Value: flight_date, Label: 'Flight Date' },
                // THE SECTOR THE PLAN IS FOR, read through the flight.
                // FLIGHT_DISPATCH names the flight and the date and stops
                // there, so a plan opened on its own said which flight it was
                // for without saying where that flight goes.
                { Value: flight_schedule.origin_airport, Label: 'Origin' },
                { Value: flight_schedule.destination_airport, Label: 'Destination' },
                { Value: dispatch_source, Label: 'Source' },
                { Value: ofplan_reference, Label: 'OFP Reference' }
            ]
        },

        FieldGroup #AircraftCrew: {
            Data: [
                { Value: tail_number, Label: 'Tail Number' },
                { Value: captain_id, Label: 'Captain ID' },
                { Value: dispatcher_id, Label: 'Dispatcher ID' }
            ]
        },

        FieldGroup #DispatchTiming: {
            Data: [
                { Value: atd, Label: 'Actual Time of Departure' },
                { Value: ata, Label: 'Actual Time of Arrival' },
                { Value: dispatch_timestamp, Label: 'Dispatch Timestamp' }
            ]
        },

        FieldGroup #DispatchQty: {
            Data: [
                { Value: dispatch_qty_cm, Label: 'Dispatch Quantity' },
                { Value: rob_departure_cm, Label: 'FOB at Departure' },
                { Value: payload_cm, Label: 'Payload Weight' }
            ]
        },

        FieldGroup #FlightData: {
            Data: [
                { Value: flight_level, Label: 'Flight Level' },
                { Value: wind_component, Label: 'Wind Component (knots)' },
                { Value: alternate_airport, Label: 'Alternate Airport' },
                { Value: remarks, Label: 'Remarks' }
            ]
        },

        FieldGroup #DispatchAdmin: {
            Data: [
                { Value: created_at, Label: 'Created At' },
                { Value: created_by, Label: 'Created By' },
                { Value: modified_at, Label: 'Modified At' },
                { Value: modified_by, Label: 'Modified By' }
            ]
        }
    }
);

// Flight Dispatch field-level annotations
annotate FuelOrderService.FlightDispatches with {
    ID                   @UI.Hidden;
    dispatch_order_id        @title: 'Dispatch Order ID';
    flight_number        @title: 'Flight Number';
    flight_date          @title: 'Flight Date';
    tail_number          @title: 'Tail Number';
    captain_id           @title: 'Captain ID';
    dispatcher_id        @title: 'Dispatcher ID';
    atd                  @title: 'ATD (UTC)';
    ata                  @title: 'ATA (UTC)';
    dispatch_timestamp   @title: 'Dispatch Time';
    dispatch_qty_kg      @title: 'Dispatch Qty (kg)';
    rob_departure_kg     @title: 'Plan FOB (Pre-fueling)';
    payload_kg           @title: 'Payload (kg)';
    flight_level         @title: 'Flight Level';
    wind_component       @title: 'Wind Component';
    alternate_airport    @title: 'Alternate Airport';
    dispatch_source      @title: 'Dispatch Source';
    ofplan_reference     @title: 'OFP Reference';
    remarks              @title: 'Remarks' @UI.MultiLineText;
    created_at           @title: 'Created At' @Common.FieldControl: #ReadOnly;
    created_by           @title: 'Created By' @Common.FieldControl: #ReadOnly;
    modified_at          @title: 'Modified At' @Common.FieldControl: #ReadOnly;
    modified_by          @title: 'Modified By' @Common.FieldControl: #ReadOnly;
};

// Import action annotations
annotate FuelOrderService with @(
    Common.SideEffects #DispatchImport: {
        TargetEntities: [FlightDispatches]
    }
);

annotate FuelOrderService.importFlightDispatchExcel with (
    fileContent @title: 'Excel File'
                @Core.MediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                @Core.ContentDisposition.Filename: fileName
                @Core.ContentDisposition.Type: 'inline',
    fileName    @title: 'File Name'
                @UI.Hidden: true
);

// ============================================================================
// WP-UI-02 — LABELS FOR THE PHASE 1 FIELDS
//
// Supersedes the WP-UI-01 field-level block. Two changes beyond wording:
//
//   1. @title is now the ONLY label annotation. WP-UI-01 set @title AND
//      @Common.Label on the same fields, and @Common.Label wins in the
//      emitted EDMX — so every @title on those fields was dead text. Reading
//      the source would have shown the intended label while the screen showed
//      the other one.
//
//   2. Three labels are deliberate and must not be shortened or generalised:
//        FUEL_TICKETS.quantity_kg          Uplift by Meter (kg)
//        FUEL_DELIVERIES.fob_delta_kg      Uplift by Gauge (kg)
//        FUEL_DELIVERIES.recon_variance_kg Meter vs Gauge Variance (kg)
//      Together they say what the reconciliation is: two measurements of one
//      uplift, each named for what measured it, and the difference between
//      them. "Canonical Mass" and "FQIS Uplift" named the mechanism; these
//      name the meaning.
//
// "Fuel on Board" is written out rather than abbreviated to FOB, which is
// unambiguous to a mixed audience where FOB is not.
//
// Appended as self-contained `annotate ... with { }` blocks. A CDS annotation
// binds to whatever declaration follows it, so inserting into an existing
// block is the operation that silently reassigns one.
// ============================================================================

annotate FuelOrderService.FuelOrders with {
    // DERIVED WHERE THERE IS A PLAN TO DERIVE IT FROM, and editable because
    // there is not always one: an order raised without a dispatch plan - a
    // verbal top-up, a manual order - is typed. Marking it read-only made CAP
    // DROP the typed value from the request, so such an order landed with no
    // quantity at all and could not be submitted. order-service.js fills it
    // from the plan's uplift over the density whenever the plan supplies one.
    ordered_quantity     @Measures.Unit: uom_code @title: 'Ordered Quantity (LTR)';
    uom_code             @title: 'Unit of Measure';
    ordered_quantity_kg  @title: 'Ordered Quantity (kg)'   @Common.FieldControl: #ReadOnly;
    // TYPED, not derived (Sep 2026): the orderer states the density the
    // supplier will convert at, starting from the 0.8 standard. The two
    // quantities follow it - order-service.js.
    conversion_density   @title: 'Conversion Density (kg/L)';
    conversion_source    @title: 'Density Source'          @Common.FieldControl: #ReadOnly;

    // Associations and audit fields. Not on the package list, but every one
    // of these renders somewhere and the underscored ones render as-is.
    flight               @title: 'Flight';
    airport              @title: 'Airport';
    supplier             @title: 'Supplier';
    contract             @title: 'Contract';
    product              @title: 'Product';
    uom                  @title: 'Unit of Measure';
    currency             @title: 'Currency';
    deliveries           @title: 'Deliveries';
    tickets              @title: 'Tickets';
};

annotate FuelOrderService.FuelTickets with {
    quantity         @Measures.Unit: uom_code  @title: 'Claimed Quantity';
    quantity_metered @Measures.Unit: uom_code  @title: 'Metered Quantity'
                     @Common.FieldControl: #ReadOnly;
    meter_start      @Measures.Unit: uom_code  @title: 'Meter Start';
    meter_end        @Measures.Unit: uom_code  @title: 'Meter End';
    // F4 - was missing entirely here (present on TicketService's copy of
    // this same field, not on this one).
    uom_code         @title: 'Unit of Measure'
                     @Common.ValueList: {
                         CollectionPath: 'UnitsOfMeasure',
                         Parameters: [
                             { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: uom_code, ValueListProperty: 'uom_code' }
                         ]
                     };

    // Mandatory on a litre ticket here too - same rule as the standalone
    // screen, same per-row control.
    density_value    @Measures.Unit: density_uom  @title: 'Density'
                     @Common.FieldControl: densityFieldControl;
    density_uom      @title: 'Density Unit'
        // EDITABLE SINCE 27 Oct 2026. It was read-only ("always KGL"), and CAP
        // drops a read-only field from the request - so a vendor's lb/USG
        // figure arrived unitless and was stored as kg/L, 8.3 times too
        // dense. The operator states the unit the ticket is printed in;
        // ticket-measurement.js converts and the row is still stored as KGL.
        @Common.QuickInfo: 'The unit the ticket states: KGL (kg/L), KGM (kg/m3) or LBG (lb per US gallon). Saved as KGL.';
    density_basis    @title: 'Density Basis';
    density_temp_c   @title: 'Density Temperature (°C)';
    quantity_flag    @title: 'Quantity Basis';
    rate_per_litre   @title: 'Rate (per litre)' @Measures.ISOCurrency: currency_code;
    currency_code    @title: 'Currency';
    total_amount     @title: 'Total Amount' @Core.Computed;

    // One of the three. The meter's answer to "how much fuel went on".
    quantity_kg      @title: 'Uplift by Meter (kg)' @Common.FieldControl: #ReadOnly;

    batch_coa_ref    @title: 'Batch Certificate';
    ticket_source    @title: 'Ticket Source';
    match_status     @title: 'Match Status' @Common.FieldControl: #ReadOnly;

    // Read-only here: the order is already known (this ticket belongs to
    // it already, by composition), unlike TicketService's standalone
    // create screen where order is the first, explicit F4 pick.
    // NOT FieldControl:ReadOnly, despite being fixed by the nav-property
    // path and never user-edited here. EMPIRICALLY: that annotation (and
    // Core.Computed, tried and rejected too) makes CAP's generic handler
    // strip order_ID from a deep-insert via .../FuelOrders(id)/tickets
    // entirely - the framework writes this association from the nav
    // context on create, and a "read-only" marking blocks that write same
    // as a real one, leaving order_ID null and the create's read-back
    // returning 204 with an empty body. The frontend then has nothing to
    // navigate to and renders "Invalid resource path ...tickets($uid=...)" -
    // this was the actual cause of that error, not the creationMode
    // setting fixed earlier (that fix stays; it was necessary but not
    // sufficient). No ValueList/F4 is offered on this field in this
    // service, so there is no UI affordance to edit it even though it is
    // not formally locked.
    order @(
        Common: {
            Label: 'Fuel Order',
            Text: order.order_number,
            TextArrangement: #TextOnly
        }
    );
    flight @(
        Common: {
            Label: 'Flight',
            Text: flight.flight_number,
            TextArrangement: #TextOnly
        }
    );
    // 'Fuel Delivery' everywhere: the F4 block below names it that, and two
    // labels on one field is a field that reads differently on two screens.
    delivery         @title: 'Fuel Delivery';
    created_at       @title: 'Created At';
    created_by       @title: 'Created By';
    modified_at      @title: 'Changed At';
    modified_by      @title: 'Changed By';
};

annotate FuelOrderService.FuelDeliveries with {
    // aircraft_reg's title/mandatory/ValueList now live on the earlier
    // annotate block above, alongside the rest of the AircraftOrder facet.
    delivered_quantity  @Measures.Unit: uom_code;
    uom_code            @title: 'Unit of Measure';
    delivery_method     @title: 'Delivery Method';
    // See the note on FuelOrderService.FuelTickets.flight_date.
    flight_date         @title: 'Flight Date' @Common.FieldControl: #ReadOnly;
    // Computed by flight-variance.js on every write - read-only for the same
    // reason the reconciliation fields are.
    flight_variance_kg      @title: 'Flight Variance (kg)' @Common.FieldControl: #ReadOnly;
    flight_variance_status  @title: 'Flight Variance Status' @Common.FieldControl: #ReadOnly;
    flight_delivered_kg     @title: 'Total Delivered, Flight (kg)' @Common.FieldControl: #ReadOnly;
    flight_metered_kg       @title: 'Total Metered, Flight (kg)' @Common.FieldControl: #ReadOnly;
    flight_tolerance_kg     @title: 'Tolerance (kg)' @Common.FieldControl: #ReadOnly;

    // Same statement as the ledger's INITIAL row, for the same reason: an
    // arrival figure with no arriving leg behind it reads as a carried
    // balance and is a seeded one. Say it rather than let it imply a chain.
    fob_at_arrival_kg   @title: 'Fuel on Board at Arrival (kg)'
                        @Common.QuickInfo: 'What the gauge read at chocks-on, at the end of the arriving leg. The arriving leg ITSELF is not modelled in this dataset - no tail here has a predecessor flight - so this figure is the balance at the START OF THE DEMONSTRATION PERIOD, seeded rather than carried from a prior leg''s closure.';
    fob_before_kg       @title: 'Fuel on Board Before Refuelling (kg)';
    fob_after_kg        @title: 'Fuel on Board After Refuelling (kg)';

    // The second of the three. The aircraft's own answer to the same
    // question the meter answered, which is why the wording is parallel.
    fob_delta_kg        @title: 'Uplift by Gauge (kg)' @Common.FieldControl: #ReadOnly;

    ground_burn_kg      @title: 'Ground Burn (kg)' @Common.FieldControl: #ReadOnly;
    fob_source          @title: 'Gauge Reading Source';
    fob_rounding_kg     @title: 'Gauge Rounding (kg)';

    // The third. Names both sides, so the number needs no explanation.
    recon_variance_kg   @title: 'Meter vs Gauge Variance (kg)' @Common.FieldControl: #ReadOnly;

    recon_status        @title: 'Reconciliation Status' @Common.FieldControl: #ReadOnly;
    supplier_count      @title: 'Supplier Count' @Common.FieldControl: #ReadOnly;

    order               @title: 'Fuel Order';
    sales_order         @title: 'Sales Order';
    created_at          @title: 'Created At';
    created_by          @title: 'Created By';
    modified_at         @title: 'Changed At';
    modified_by         @title: 'Changed By';
};

// ----------------------------------------------------------------------------
// Internal carriers. Not labelled, hidden.
//
// These five virtuals exist only to feed a Criticality: reference. Their value
// is an integer colour code, so a user-facing label would be inventing a
// meaning they do not have — "Status Criticality" describes the mechanism, not
// anything an operator wants in a column. Hidden instead, following the house
// treatment of ID and of canSubmit, which is already @UI.Hidden.
//
// Hiding a field does not stop it being read as a Criticality source.
// ----------------------------------------------------------------------------

annotate FuelOrderService.FuelOrders with {
    statusCriticality   @UI.Hidden;
    priorityCriticality @UI.Hidden;
};

annotate FuelOrderService.FuelDeliveries with {
    statusCriticality   @UI.Hidden;
    varianceCriticality @UI.Hidden;
};

// ----------------------------------------------------------------------------
// WP-18 — labels for the plan versioning and stack fields.
//
// Beyond WP-18's stated scope, and included because omitting them regresses a
// criterion that is already merged: WP-UI-02 requires that no field in these
// entities renders its technical name, and its harness failed on
// dispatch_plan_ID the moment the association was added. The FLIGHT_DISPATCH
// fields follow for the same reason — they are user-facing on the Flight
// Dispatch list.
// ----------------------------------------------------------------------------

annotate FuelOrderService.FuelOrders with {
    dispatch_plan @title: 'Operational Flight Plan';
};

annotate FuelOrderService.FlightDispatches with {
    // The regulated stack. Additional and extra are labelled so the
    // distinction DSP454 protects is visible on screen, not just in the model.
    trip_fuel_kg          @title: 'Trip Fuel (kg)';
    contingency_fuel_kg   @title: 'Contingency Fuel (kg)';
    alternate_fuel_kg     @title: 'Alternate Fuel (kg)';
    final_reserve_kg      @title: 'Final Reserve (kg)';
    additional_fuel_kg    @title: 'Additional Fuel (kg)';
    taxi_fuel_kg          @title: 'Taxi Fuel (kg)';
    extra_fuel_kg         @title: 'Extra Fuel, Commander (kg)';

    // Derived, so read-only.
    block_fuel_kg         @title: 'Total Fuel Requirement (kg)'      @Common.FieldControl: #ReadOnly;
    required_uplift_kg    @title: 'Required Uplift (kg)' @Common.FieldControl: #ReadOnly;

    // Versioning. Every one of these is set by the import, never typed.
    plan_group_id         @title: 'Plan Family'          @Common.FieldControl: #ReadOnly;
    plan_version          @title: 'Plan Version'         @Common.FieldControl: #ReadOnly;
    plan_version_source   @title: 'Version Source'       @Common.FieldControl: #ReadOnly;
    plan_status           @title: 'Plan Status'          @Common.FieldControl: #ReadOnly;
    superseded_by         @title: 'Superseded By'        @Common.FieldControl: #ReadOnly;
    version_gap_flag      @title: 'Version Gap'          @Common.FieldControl: #ReadOnly;
    versions_skipped      @title: 'Versions Skipped'     @Common.FieldControl: #ReadOnly;
};

annotate FuelOrderService.FlightSchedule with {
    flight_leg_id         @title: 'Flight Leg ID'        @Common.FieldControl: #ReadOnly;
};

// ----------------------------------------------------------------------------
// WP-07B — labels for the tail association.
//
// Beyond the stated scope for the same reason as WP-18's: WP-UI-02 requires
// that no field in these entities render its technical name, and its harness
// failed on tail_registration the moment the association was added. A merged
// criterion is a merged criterion.
// ----------------------------------------------------------------------------

annotate FuelOrderService.FuelTickets    with { tail @title: 'Aircraft (Register)'; };
annotate FuelOrderService.FuelDeliveries with { tail @title: 'Aircraft (Register)'; };
annotate FuelOrderService.FlightSchedule with { tail @title: 'Aircraft (Register)'; };
annotate FuelOrderService.FlightDispatches with { tail @title: 'Aircraft (Register)'; };

// ============================================================================
// FuelOrderService projects AIRCRAFT_REGISTRATIONS and annotated it not at
// all, so `tail` on a ticket and on a delivery resolved and had nowhere to
// land.
//
// #RegistrationKey carries the SAME NAME AND THE SAME FOUR FACTS as
// BurnService's block. Deliberate: a reader moving between services should
// not find the aircraft described differently in each. Identical where the
// reader does not differ.
// ============================================================================
annotate FuelOrderService.AircraftRegistrations with @(
    UI: {
        HeaderInfo: {
            TypeName       : 'Aircraft',
            TypeNamePlural : 'Aircraft Register',
            Title          : { Value: registration },
            Description    : { Value: aircraft_type_code }
        },
        // #RegistrationKey removed with the Aircraft Register facet that was
        // its only reader in this service. HeaderInfo stays: `tail` is still
        // a navigable association, so the target still needs a name and a
        // title when someone reaches it. BurnService keeps its own copy of
        // the field group for the facets that still show one there.
    }
);

// ============================================================================
// PLANNED OR SUPPLEMENTARY (Sep 2026).
//
// The flight's planned uplift, or fuel ordered on top of it. A picker rather
// than a typed code: the two values are the whole of the choice.
//
// NOT order_type, which is beside it in the model and answers whether this
// order is ORIGINAL or amends / increments / tankers against another - the
// manual-creation action already writes that one.
// ============================================================================
annotate FuelOrderService.FuelOrders with {
    order_category @(
        title: 'Order Type',
        Common: {
            Text: order_category,
            TextArrangement: #TextOnly,
            ValueListWithFixedValues: true,
            ValueList: {
                Label: 'Order Type',
                CollectionPath: 'OrderCategories',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: order_category, ValueListProperty: 'code' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'name' }
                ]
            }
        }
    );
};

// The ticket app's delivery choice, mirrored here so the embedded ticket
// screen labels it the same way (ticket-fiori-annotations.cds holds the F4).
annotate FuelOrderService.FuelTickets with {
    create_new_delivery @title: 'Create new delivery for this ticket';
};

// ============================================================================
// THE TICKET'S DELIVERY AND ITS CURRENCY, on the ticket page reached from a
// fuel order. Both mirror TicketService.FuelTickets: the same two screens
// capture the same ticket, and a field on one and not the other is how an
// operator learns the apps disagree.
// ============================================================================
annotate FuelOrderService.FuelTickets with {
    delivery @(
        Common: {
            Label: 'Fuel Delivery',
            Text: delivery.delivery_number,
            TextArrangement: #TextOnly,
            ValueList: {
                Label: 'Deliveries for this flight',
                CollectionPath: 'FuelDeliveries',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: delivery_ID, ValueListProperty: 'ID' },
                    { $Type: 'Common.ValueListParameterIn', LocalDataProperty: flight_ID, ValueListProperty: 'flight_ID' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'delivery_number' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'delivery_date' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'delivery_time' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'delivered_quantity' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'status' }
                ]
            }
        }
    );
    create_new_delivery @Common.QuickInfo: 'Ticked, a new delivery is raised for this ticket and whatever is in Fuel Delivery is ignored. Two suppliers fuelling one turnaround are one delivery with two tickets; a separate uplift is a separate delivery, and only the person capturing it can tell which this is.';
    currency_code @(
        Common: {
            Label: 'Currency',
            ValueListWithFixedValues: true,
            ValueList: {
                Label: 'Currency',
                CollectionPath: 'Currencies',
                Parameters: [
                    { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: currency_code, ValueListProperty: 'currency_code' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'currency_name' },
                    { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'symbol' }
                ]
            }
        }
    );
};

// ===========================================================================
// SELF-SUPPLY: THE DROPDOWN, THE STO, AND WHAT A TICK CLOSES - 9 Dec 2026
// ===========================================================================

annotate FuelOrderService.FuelOrders with {

    // ---- THE DROPDOWN -----------------------------------------------------
    //
    // ValueListWithFixedValues, so it renders as a SELECT and not as a
    // dialog: two values do not deserve a pop-up with a search field.
    //
    // THE STORED CODES AND THE LABELS DIFFER, and that is deliberate. The
    // codes were deployed in October, carry seeded rows, and are what
    // postStorageUplift and the harnesses read. Renaming them to match a
    // screen label would break all three to change a word that the code
    // list's own name column already changes - STORAGE reads as "Temp storage
    // location" and BULK as "Bulk storage location".
    fuel_supply_source @title: 'Fuel Supply Source'
        @Common.QuickInfo: 'Where this order draws its fuel. Supplier: bought from the mapped fuel supplier, and S/4 sees a purchase order and a goods receipt. Own - Fuel Farm: the airline own stock at its fuel farm, and S/4 sees a stock transport order, a goods issue and a goods receipt as expense. Temp storage location: fuel that came off another aircraft, already owned and already valued, so there is no S/4 purchase document at all.'
        @Common.Text: fuel_supply_source_text.name
        @Common.TextArrangement: #TextOnly
        @Common.ValueListWithFixedValues: true
        @Common.ValueList: {
            CollectionPath: 'UpliftSources',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: fuel_supply_source, ValueListProperty: 'code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'name' }
            ]
        };

    // ---- THE STOCK TRANSPORT ORDER ---------------------------------------
    //
    // ALL THREE @readonly, and the decision behind that was explicit: the
    // status is READ FROM S/4, never derived here and never typed. A typeable
    // STO number invites recording a document that does not exist, and
    // nothing would ever reconcile against it - the same ruling the fifteen
    // s4_* fields on the fuel ticket took on 5 Nov.
    //
    // NO FIELD CONTROL IS NEEDED. None of the three carries a value help, so
    // a static @readonly is safe here in a way it is not on the supplier
    // field - there is no picker to render and then refuse to open.
    @readonly s4_sto_number @title: 'STO No.'
        @Common.QuickInfo: 'The S/4 stock transport order this fuel moves on, raised when the order is created. Empty on an order supplied by a vendor, which uses the purchase order instead.';
    @readonly s4_sto_item   @title: 'STO Item';
    @readonly sto_status    @title: 'STO Status'
        @Common.QuickInfo: 'What S/4 last reported about the stock transport order: CREATED, IN_PROGRESS once a goods issue has posted against it, COMPLETED when it is fully delivered. Read from S/4, never maintained here.'
        @Common.ValueListWithFixedValues: true
        @Common.ValueList: {
            CollectionPath: 'StoStatuses',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: sto_status, ValueListProperty: 'code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'name' }
            ]
        };

    // ---- WHAT THE MAPPINGS SAY -------------------------------------------
    mappedSupplyMode      @title: 'Mapped supply source'
        @Common.QuickInfo: 'What the station and flight mappings say this order should draw on. Shown beside the order own choice so a deliberate departure from the mapping is visible rather than silent; neither corrects the other.';
    mappedFuelSupplier    @title: 'Mapped fuel supplier';
    intoPlaneMode         @title: 'Into-plane arrangement'
        @Common.QuickInfo: 'Who puts the fuel in the wing under the mapping that applies: SUPPLIER if the fuel supplier does it, THIRD_PARTY if a separate agent does, SELF if the airline does. A different question from the fuel supply source, which is whose fuel it is.';
    intoPlaneAgentName    @title: 'Into-plane agent';
    intoPlaneAgentCode    @title: 'Into-plane agent code';
    intoPlaneContractNo   @title: 'Handling contract';
    intoPlaneContractLine @title: 'Handling contract line item';
    supplyFieldControl    @UI.Hidden;

    // ---- WHAT SELF-SUPPLY CLOSES ON THE ORDER -----------------------------
    //
    // WITHOUT THESE TWO LINES THE CONTROL DOES NOTHING. It was declared,
    // filled on every read and named in the side effect, and none of that
    // closes a field - the field has to POINT AT it. Caught by checking,
    // after the rest of the item was built and working.
    //
    // NOT a static #ReadOnly: both carry a value help, and Fiori renders the
    // F4 on a statically read-only field and then refuses to open it.
    supplier_ID           @Common.FieldControl: supplyFieldControl;
    contract_ID           @Common.FieldControl: supplyFieldControl;
}

// CHANGING THE SOURCE HAS TO REDRAW WHAT IT GOVERNS.
//
// WITHOUT THIS THE SCREEN LIES. Every target below is computed on READ, so
// picking Self changes the stored field and NOTHING else: the supplier stays
// open, the mapped columns still show the old answer, and the S/4 card still
// points the reader at the purchase-order arm. The side effect is what asks
// for the re-read.
annotate FuelOrderService.FuelOrders with @(
    Common.SideEffects #SupplySourcePicked: {
        SourceProperties: [ fuel_supply_source ],
        TargetProperties: [ 'supplyFieldControl', 'mappedSupplyMode', 'mappedFuelSupplier',
                            'intoPlaneMode', 'intoPlaneAgentName', 'intoPlaneAgentCode',
                            'intoPlaneContractNo', 'intoPlaneContractLine',
                            'supplier_ID', 'contract_ID' ]
    }
);
