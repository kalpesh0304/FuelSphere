using StoTrackerService from './sto-tracker-service';

// ===========================================================================
// STO TRACKER (UPLIFT FROM BULK STORAGE) - List Report + Object Page
// ===========================================================================
//
// "Fiori Elements List Report + Object Page on CAP, read-only except for the
// listed actions."
//
// EVERYTHING THE APP SHOWS IS HERE AND NOT IN THE UI5 PROJECT. The thirty-odd
// apps beside this repository carry a generated manifest and no local
// annotation terms, so the screen is whatever this file says - which is also
// why a column added here appears without the app being rebuilt.
//
// THE COLUMN ORDER IS THE SPECIFICATION'S ORDER, deliberately, because that
// order is a reading order: the light, then which STO, then which flight,
// then where, then the quantities, then the documents, then the money. A
// controller scanning two hundred rows reads left to right and stops at the
// first column that answers their question.

annotate StoTrackerService.StoTrackers with @(

    UI: {
        // ---- the object page header -------------------------------------
        HeaderInfo: {
            TypeName: 'Stock Transport Order',
            TypeNamePlural: 'Stock Transport Orders',

            // THE STO NUMBER IS THE TITLE AND IT IS EMPTY ON EVERY ROW
            // TODAY, which would give every object page a blank heading. The
            // order number is the description beneath it, so a row is always
            // identifiable even before an STO exists - the alternative, a
            // page titled nothing, is how a reader concludes the app is
            // broken rather than that the integration is missing.
            Title: { Value: sto_number },
            Description: { Value: order_number }
        },

        // ---- the traffic light, as a rated data point --------------------
        //
        // CRITICALITY COMES FROM THE DATA, NOT FROM THE ANNOTATION. The light
        // and its UI.Criticality value are both stored on the row, derived
        // together, so there is no mapping here that could fall out of step
        // with the rules in srv/lib/sto-tracker.js.
        DataPoint#Light: {
            Value: traffic_light,
            Title: 'Status',
            Criticality: criticality
        },
        DataPoint#Variance: {
            Value: variance_pct,
            Title: 'Quantity variance',
            Criticality: criticality
        },

        // ---- the filter bar ---------------------------------------------
        //
        // "Filters: date range, station, tank farm plant, into-plane agent,
        // status, traffic light, flight, tail, STO number, my stations only."
        //
        // THE DATE RANGE IS flight_date AND IS DELIBERATELY NOT DEFAULTED
        // HERE. "Today and yesterday" is a RELATIVE range, and a
        // SelectionVariant can only hold absolute values - a default of
        // 2026-12-09 would be wrong on 10 December and every day after. The
        // relative range belongs in the app's manifest as
        // useSemanticDateRange, which gives the user Today / Yesterday /
        // Last X days on this field; the service-side default view below is
        // "open items", which is the half of the specified default that can
        // be expressed correctly in data.
        SelectionFields: [
            flight_date,
            station_code,
            traffic_light,
            status,
            supplying_plant,
            into_plane_agent_code,
            flight_number,
            tail_registration,
            sto_number,
            carrier_code
        ],

        // ---- the list ----------------------------------------------------
        LineItem: [
            // THE LIGHT FIRST, because it is the only column that says
            // whether the row needs you.
            { $Type: 'UI.DataFieldForAnnotation', Target: '@UI.DataPoint#Light',
              Label: 'Status', ![@UI.Importance]: #High },

            { Value: sto_number,        Label: 'STO No.',       ![@UI.Importance]: #High },
            { Value: sto_item,          Label: 'Item',          ![@UI.Importance]: #Low },
            { Value: status,            Label: 'Status',        ![@UI.Importance]: #High },

            { Value: flight_number,     Label: 'Flight',        ![@UI.Importance]: #High },
            { Value: flight_date,       Label: 'Flight date',   ![@UI.Importance]: #High },
            { Value: sector,            Label: 'Sector',        ![@UI.Importance]: #Medium },
            { Value: tail_registration, Label: 'Tail',          ![@UI.Importance]: #Medium },

            { Value: station_code,      Label: 'Station',       ![@UI.Importance]: #High },
            { Value: receiving_plant,   Label: 'Receiving plant', ![@UI.Importance]: #Low },
            { Value: supplying_plant,   Label: 'Tank farm plant', ![@UI.Importance]: #Medium },
            { Value: supplying_storage_loc, Label: 'Storage loc.', ![@UI.Importance]: #Low },
            { Value: into_plane_agent_name, Label: 'Into-plane agent', ![@UI.Importance]: #Medium },

            { Value: order_number,      Label: 'Fuel order',    ![@UI.Importance]: #Medium },
            { Value: fo_quantity,       Label: 'FO quantity',   ![@UI.Importance]: #Medium },
            { Value: sto_quantity,      Label: 'STO quantity',  ![@UI.Importance]: #High },
            { Value: actual_quantity,   Label: 'Actual uplift', ![@UI.Importance]: #High },
            { Value: variance_qty,      Label: 'Variance',      ![@UI.Importance]: #High },
            { $Type: 'UI.DataFieldForAnnotation', Target: '@UI.DataPoint#Variance',
              Label: 'Variance %', ![@UI.Importance]: #High },

            { Value: ticket_number,     Label: 'Fuel ticket',   ![@UI.Importance]: #Medium },
            { Value: gi_number,         Label: 'GI document',   ![@UI.Importance]: #Medium },
            { Value: gi_date,           Label: 'GI date',       ![@UI.Importance]: #Low },
            { Value: gr_number,         Label: 'GR document',   ![@UI.Importance]: #Medium },
            { Value: gr_date,           Label: 'GR date',       ![@UI.Importance]: #Low },
            { Value: gr_accounting_doc, Label: 'GR accounting doc.', ![@UI.Importance]: #Low },

            { Value: into_plane_accrual, Label: 'Into-plane accrual', ![@UI.Importance]: #Low },
            { Value: royalty_accrual,    Label: 'Royalty accrual',    ![@UI.Importance]: #Low },
            { Value: into_plane_invoice_no,     Label: 'Into-plane invoice', ![@UI.Importance]: #Low },
            { Value: into_plane_invoice_status, Label: 'Invoice status',     ![@UI.Importance]: #Low },

            { Value: delivery_completed, Label: 'Delivery completed', ![@UI.Importance]: #Medium },
            { Value: last_derived_at,    Label: 'Last updated',       ![@UI.Importance]: #Low },

            // AGE IS SORTABLE AND NOT FILTERABLE, and that is a consequence
            // of it being computed on every read rather than stored. An age
            // in a column is wrong one second later; a filter on such a
            // column would be meaningless.
            { Value: ageHours,           Label: 'Age (h)',            ![@UI.Importance]: #Medium },

            // THE REASON, LAST AND WIDE. It is a sentence, not a code, and it
            // is the column that saves the reader opening the row.
            { Value: traffic_light_reason, Label: 'Why',              ![@UI.Importance]: #Medium },

            // ---- the actions, on the row ---------------------------------
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.refresh',
              Label: 'Refresh' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.retryPosting',
              Label: 'Retry posting' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.notify',
              Label: 'Notify' }
        ],

        // ---- the default sort -------------------------------------------
        //
        // WORST FIRST, THEN OLDEST. criticality ascending puts 1 (red) at the
        // top, which is the one ordering a tracker must open in; flight_date
        // descending behind it puts today above last month. A default sort on
        // the key would make the first screen a random sample.
        PresentationVariant: {
            SortOrder: [
                { Property: criticality, Descending: false },
                { Property: flight_date, Descending: true }
            ],
            Visualizations: ['@UI.LineItem']
        },

        // =================================================================
        // THE FIVE KPI BUCKETS, AS TABS
        // =================================================================
        //
        // "KPI header: STOs open / GI pending / GR pending / variance out of
        // tolerance / invoice pending."
        //
        // RENDERED AS TABS WITH COUNTS, which is the Fiori Elements mechanism
        // that needs no custom code: each SelectionPresentationVariant below
        // becomes a tab, and the framework puts the row count on it. A KPI
        // header proper needs an analytical annotation and a custom header
        // facet, and would show the same five numbers without being clickable
        // - these are, and a controller wanting "the eleven GR-pending ones"
        // gets them in one press.
        //
        // EACH FILTERS ONE STORED FLAG. The flags are derived in
        // srv/lib/sto-tracker.js and the KPI entity counts the same columns,
        // so a tab's count and the KPI figure cannot disagree.
        SelectionPresentationVariant #Open: {
            Text: 'Open',
            SelectionVariant: { SelectOptions: [
                { PropertyName: is_open, Ranges: [{ Sign: #I, Option: #EQ, Low: true }] }
            ]},
            // INLINED, NOT REFERENCED. A path to @UI.PresentationVariant
            // compiles and emits Path= rather than AnnotationPath=, which
            // Fiori Elements does not resolve - the tab then renders with a
            // default unsorted table and the red rows are no longer first,
            // which is the one ordering this app exists to provide. Repeated
            // five times rather than shared, because a shared reference that
            // silently does not resolve is worse than a repetition a reader
            // can see.
            PresentationVariant: {
                SortOrder: [
                    { Property: criticality, Descending: false },
                    { Property: flight_date, Descending: true }
                ],
                Visualizations: [ '@UI.LineItem' ]
            }
        },
        SelectionPresentationVariant #GiPending: {
            Text: 'GI pending',
            SelectionVariant: { SelectOptions: [
                { PropertyName: gi_pending, Ranges: [{ Sign: #I, Option: #EQ, Low: true }] }
            ]},
            // INLINED, NOT REFERENCED. A path to @UI.PresentationVariant
            // compiles and emits Path= rather than AnnotationPath=, which
            // Fiori Elements does not resolve - the tab then renders with a
            // default unsorted table and the red rows are no longer first,
            // which is the one ordering this app exists to provide. Repeated
            // five times rather than shared, because a shared reference that
            // silently does not resolve is worse than a repetition a reader
            // can see.
            PresentationVariant: {
                SortOrder: [
                    { Property: criticality, Descending: false },
                    { Property: flight_date, Descending: true }
                ],
                Visualizations: [ '@UI.LineItem' ]
            }
        },
        SelectionPresentationVariant #GrPending: {
            Text: 'GR pending',
            SelectionVariant: { SelectOptions: [
                { PropertyName: gr_pending, Ranges: [{ Sign: #I, Option: #EQ, Low: true }] }
            ]},
            // INLINED, NOT REFERENCED. A path to @UI.PresentationVariant
            // compiles and emits Path= rather than AnnotationPath=, which
            // Fiori Elements does not resolve - the tab then renders with a
            // default unsorted table and the red rows are no longer first,
            // which is the one ordering this app exists to provide. Repeated
            // five times rather than shared, because a shared reference that
            // silently does not resolve is worse than a repetition a reader
            // can see.
            PresentationVariant: {
                SortOrder: [
                    { Property: criticality, Descending: false },
                    { Property: flight_date, Descending: true }
                ],
                Visualizations: [ '@UI.LineItem' ]
            }
        },
        SelectionPresentationVariant #VarianceOut: {
            Text: 'Variance out of tolerance',
            SelectionVariant: { SelectOptions: [
                { PropertyName: variance_out, Ranges: [{ Sign: #I, Option: #EQ, Low: true }] }
            ]},
            // INLINED, NOT REFERENCED. A path to @UI.PresentationVariant
            // compiles and emits Path= rather than AnnotationPath=, which
            // Fiori Elements does not resolve - the tab then renders with a
            // default unsorted table and the red rows are no longer first,
            // which is the one ordering this app exists to provide. Repeated
            // five times rather than shared, because a shared reference that
            // silently does not resolve is worse than a repetition a reader
            // can see.
            PresentationVariant: {
                SortOrder: [
                    { Property: criticality, Descending: false },
                    { Property: flight_date, Descending: true }
                ],
                Visualizations: [ '@UI.LineItem' ]
            }
        },
        SelectionPresentationVariant #InvoicePending: {
            Text: 'Invoice pending',
            SelectionVariant: { SelectOptions: [
                { PropertyName: invoice_pending, Ranges: [{ Sign: #I, Option: #EQ, Low: true }] }
            ]},
            // INLINED, NOT REFERENCED. A path to @UI.PresentationVariant
            // compiles and emits Path= rather than AnnotationPath=, which
            // Fiori Elements does not resolve - the tab then renders with a
            // default unsorted table and the red rows are no longer first,
            // which is the one ordering this app exists to provide. Repeated
            // five times rather than shared, because a shared reference that
            // silently does not resolve is worse than a repetition a reader
            // can see.
            PresentationVariant: {
                SortOrder: [
                    { Property: criticality, Descending: false },
                    { Property: flight_date, Descending: true }
                ],
                Visualizations: [ '@UI.LineItem' ]
            }
        },

        // =================================================================
        // THE OBJECT PAGE
        // =================================================================
        //
        // THE EIGHT SECTIONS THE SPECIFICATION LISTS, in its order. The
        // timeline and the change log are two facets over ONE table filtered
        // by event_type - they are one list read two ways, and two tables
        // would have meant two appenders and two chances for an event to land
        // in the wrong one.
        Facets: [
            { $Type: 'UI.CollectionFacet', ID: 'Overview', Label: 'Overview',
              Facets: [
                { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Light',
                  Label: 'Why this status' },
                { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Quantities',
                  Label: 'Quantities' }
              ]},
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#FlightAndOrder',
              Label: 'Flight and order' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#StoDetails',
              Label: 'STO details' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Uplift',
              Label: 'Uplift' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Documents',
              Label: 'SAP documents' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Accounting',
              Label: 'Accounting' },
            { $Type: 'UI.ReferenceFacet', Target: 'events/@UI.LineItem',
              Label: 'Timeline and change log' },
            { $Type: 'UI.ReferenceFacet', Target: 'notifications/@UI.LineItem',
              Label: 'Notifications' }
        ],

        // The header, so the light and the figures are above the fold.
        HeaderFacets: [
            { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#Light',
              Label: 'Traffic light' },
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#HeaderKeys',
              Label: 'Where and when' }
        ],

        FieldGroup#HeaderKeys: { Data: [
            { Value: status,            Label: 'Status' },
            { Value: station_code,      Label: 'Station' },
            { Value: flight_number,     Label: 'Flight' },
            { Value: flight_date,       Label: 'Flight date' },
            { Value: ageHours,          Label: 'Age (h)' },
            { Value: last_derived_at,   Label: 'Last updated' }
        ]},

        // WHY IT IS THAT COLOUR, AND UNDER WHICH RULE. The thresholds are
        // configurable per carrier, so the reason alone is not enough - a
        // reader has to be able to see whether this row was judged by their
        // carrier's rule, by the default, or by the built-in fallback.
        FieldGroup#Light: { Data: [
            { Value: traffic_light,        Label: 'Traffic light' },
            { Value: traffic_light_reason, Label: 'Reason' },
            { Value: ruleName,             Label: 'Threshold rule' },
            { Value: ruleSource,           Label: 'Rule resolved from' },
            { Value: over_delivery_pct,    Label: 'Over-delivery tolerance %' },
            { Value: amberHours,           Label: 'Hours in amber' },
            { Value: error_message,        Label: 'S/4 message' }
        ]},

        FieldGroup#Quantities: { Data: [
            { Value: fo_quantity,         Label: 'FO quantity (planned)' },
            { Value: fo_uom,              Label: 'Unit' },
            { Value: sto_quantity,        Label: 'STO quantity (committed)' },
            { Value: sto_quantity_source, Label: 'STO quantity from' },
            { Value: actual_quantity,     Label: 'Actual uplift' },
            { Value: actual_uom,          Label: 'Unit' },
            { Value: variance_qty,        Label: 'Variance' },
            { Value: variance_pct,        Label: 'Variance %' }
        ]},

        FieldGroup#FlightAndOrder: { Data: [
            { Value: order_number,      Label: 'Fuel order' },
            { Value: flight_number,     Label: 'Flight' },
            { Value: flight_date,       Label: 'Flight date' },
            { Value: sector,            Label: 'Sector' },
            { Value: tail_registration, Label: 'Tail' },
            { Value: carrier_code,      Label: 'Carrier' },
            { Value: aibt,              Label: 'On-blocks (AIBT)' },
            { Value: fo_quantity,       Label: 'Planned quantity' }
        ]},

        FieldGroup#StoDetails: { Data: [
            { Value: sto_number,            Label: 'STO No.' },
            { Value: sto_item,              Label: 'STO item' },
            { Value: sto_status_s4,         Label: 'STO status in S/4' },
            { Value: supplying_plant,       Label: 'Supplying plant' },
            { Value: supplying_storage_loc, Label: 'Supplying storage location' },
            { Value: tank_farm_code,        Label: 'Tank farm' },
            { Value: receiving_plant,       Label: 'Receiving plant' },
            { Value: plant_source,          Label: 'Receiving plant resolved from' },
            { Value: material,              Label: 'Material' },
            { Value: account_assignment,    Label: 'Account assignment category' },
            { Value: cost_centre,           Label: 'Cost centre' },
            { Value: cost_centre_name,      Label: 'Cost centre name' },
            { Value: company_code,          Label: 'Company code' },
            { Value: profit_centre,         Label: 'Profit centre' },
            { Value: over_delivery_pct,     Label: 'Over-delivery tolerance %' },

            // THE INTO-PLANE SIDE SITS IN THE STO SECTION because its rates
            // and vendor are STO conditions in the specification's own
            // wording - and because whose fuel it is and who drives the truck
            // are two independent questions, so a self-supplied STO with a
            // third-party agent is the ordinary case and not a contradiction.
            { Value: into_plane_mode,         Label: 'Into-plane arrangement' },
            { Value: into_plane_agent_name,   Label: 'Into-plane agent' },
            { Value: into_plane_agent_code,   Label: 'Agent code' },
            { Value: into_plane_contract_no,  Label: 'Handling contract' },
            { Value: into_plane_contract_line, Label: 'Handling contract line' }
        ]},

        FieldGroup#Uplift: { Data: [
            { Value: ticket_number,    Label: 'Fuel ticket' },
            { Value: actual_quantity,  Label: 'Actual uplift' },
            { Value: actual_uom,       Label: 'Unit' },
            { Value: tail_registration, Label: 'Tail' },
            { Value: tank_farm_code,   Label: 'Drawn from' },
            { Value: delivery_completed,    Label: 'Delivery completed' },
            { Value: delivery_completed_at, Label: 'Completed at' },
            { Value: delivery_completed_by, Label: 'Completed by' }
        ]},

        FieldGroup#Documents: { Data: [
            { Value: sto_number,        Label: 'Stock transport order' },
            { Value: gi_number,         Label: 'Goods issue (351)' },
            { Value: gi_year,           Label: 'GI year' },
            { Value: gi_date,           Label: 'GI date' },
            { Value: gr_number,         Label: 'Goods receipt (101)' },
            { Value: gr_year,           Label: 'GR year' },
            { Value: gr_date,           Label: 'GR date' },
            { Value: gr_accounting_doc, Label: 'Accounting document' },
            { Value: into_plane_invoice_no, Label: 'Into-plane invoice' },
            { Value: royalty_invoice_no,    Label: 'Royalty invoice' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.openInS4',
              Label: 'Open in S/4' }
        ]},

        // THE BASIS IS IN THE SECTION, NOT IN A TOOLTIP. Both accruals are
        // null on every row because no into-plane rate and no royalty rate
        // exist in this schema to compute them from, and a reader seeing two
        // blanks beside an invoice status needs the field that says which of
        // "nothing accrued" and "nothing to accrue it from" they are looking
        // at.
        FieldGroup#Accounting: { Data: [
            { Value: into_plane_accrual,        Label: 'Into-plane accrual' },
            { Value: royalty_accrual,           Label: 'Royalty accrual' },
            { Value: accrual_currency,          Label: 'Currency' },
            { Value: accrual_basis,             Label: 'Accrual basis' },
            { Value: into_plane_invoice_status, Label: 'Into-plane invoice status' },
            { Value: gr_accounting_doc,         Label: 'GR accounting document' },
            { Value: last_notified_at,          Label: 'Last notified' },
            { Value: notification_count,        Label: 'Notifications raised' }
        ]},

        // ---- the actions on the object page ------------------------------
        Identification: [
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.refresh',
              Label: 'Refresh' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.retryPosting',
              Label: 'Retry posting' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.updateStoQuantity',
              Label: 'Update STO quantity' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.setDeliveryCompleted',
              Label: 'Set delivery completed' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.notify',
              Label: 'Notify' },
            { $Type: 'UI.DataFieldForAction', Action: 'StoTrackerService.openInS4',
              Label: 'Open in S/4' }
        ]
    }
);

// ===========================================================================
// THE TIMELINE AND THE CHANGE LOG
// ===========================================================================

annotate StoTrackerService.StoTrackerEvents with @(
    UI: {
        // ORDERED BY seq, NOT BY event_at, and that is not fussiness: a
        // status change and the light change it caused land in the same
        // millisecond, and a timeline that shows them in the wrong order
        // reads as the light having caused the status.
        PresentationVariant: {
            SortOrder: [{ Property: seq, Descending: true }],
            Visualizations: ['@UI.LineItem']
        },
        LineItem: [
            { Value: seq,        Label: '#',       ![@UI.Importance]: #Low },
            { Value: event_at,   Label: 'When',    ![@UI.Importance]: #High },
            { Value: event_type, Label: 'What',    ![@UI.Importance]: #High },
            { Value: from_value, Label: 'From',    ![@UI.Importance]: #Medium },
            { Value: to_value,   Label: 'To',      ![@UI.Importance]: #High },
            { Value: actor,      Label: 'Who',     ![@UI.Importance]: #High },
            { Value: detail,     Label: 'Detail',  ![@UI.Importance]: #Medium }
        ]
    }
);

annotate StoTrackerService.StoTrackerNotifications with @(
    UI: {
        PresentationVariant: {
            SortOrder: [{ Property: triggered_at, Descending: true }],
            Visualizations: ['@UI.LineItem']
        },
        LineItem: [
            { Value: triggered_at,   Label: 'Raised',    ![@UI.Importance]: #High },
            { Value: rule_code,      Label: 'Rule',      ![@UI.Importance]: #High },
            { Value: channel,        Label: 'Channel',   ![@UI.Importance]: #Medium },
            { Value: recipients,     Label: 'To',        ![@UI.Importance]: #High },

            // THE OUTCOME IS HIGH IMPORTANCE AND IT IS ALWAYS 'QUEUED'. No
            // channel is configured in this system, so nothing is delivered;
            // the column is prominent precisely because a reader who assumes
            // delivery will stop chasing a red STO.
            { Value: outcome,        Label: 'Outcome',   ![@UI.Importance]: #High },
            { Value: outcome_detail, Label: 'Detail',    ![@UI.Importance]: #Medium },
            { Value: subject,        Label: 'Subject',   ![@UI.Importance]: #Low }
        ]
    }
);

// ===========================================================================
// THE CONFIGURATION SCREENS
// ===========================================================================

annotate StoTrackerService.StoTrackerRules with @(
    UI: {
        HeaderInfo: { TypeName: 'Threshold rule', TypeNamePlural: 'Threshold rules',
                      Title: { Value: rule_name }, Description: { Value: carrier_code } },
        SelectionFields: [ carrier_code, is_active ],
        LineItem: [
            { Value: rule_name,              Label: 'Rule',         ![@UI.Importance]: #High },
            { Value: carrier_code,           Label: 'Carrier',      ![@UI.Importance]: #High },
            { Value: variance_tolerance_pct, Label: 'Variance tol. %', ![@UI.Importance]: #High },
            { Value: over_delivery_pct,      Label: 'Over-delivery %', ![@UI.Importance]: #High },
            { Value: ticket_due_hours,       Label: 'Ticket due (h)',  ![@UI.Importance]: #Medium },
            { Value: gr_due_hours,           Label: 'GR due (h)',      ![@UI.Importance]: #Medium },
            { Value: invoice_open_days,      Label: 'Invoice open (d)', ![@UI.Importance]: #Medium },
            { Value: amber_escalate_hours,   Label: 'Escalate amber (h)', ![@UI.Importance]: #Low },
            { Value: valid_from,             Label: 'Valid from',   ![@UI.Importance]: #Low },
            { Value: valid_to,               Label: 'Valid to',     ![@UI.Importance]: #Low },
            { Value: is_active,              Label: 'Active',       ![@UI.Importance]: #Medium }
        ],
        Facets: [
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#Rule',
              Label: 'Thresholds' }
        ],
        FieldGroup#Rule: { Data: [
            { Value: rule_name,              Label: 'Rule' },
            { Value: carrier_code,           Label: 'Carrier (empty = all)' },
            { Value: variance_tolerance_pct, Label: 'Variance tolerance %' },
            { Value: over_delivery_pct,      Label: 'Over-delivery tolerance %' },
            { Value: ticket_due_hours,       Label: 'No ticket after on-blocks (hours)' },
            { Value: gr_due_hours,           Label: 'GI posted, no GR within (hours)' },
            { Value: invoice_open_days,      Label: 'Into-plane invoice open (days)' },
            { Value: amber_escalate_hours,   Label: 'Notify after amber for (hours)' },
            { Value: valid_from,             Label: 'Valid from' },
            { Value: valid_to,               Label: 'Valid to' },
            { Value: is_active,              Label: 'Active' },
            { Value: notes,                  Label: 'Notes' }
        ]}
    }
);

annotate StoTrackerService.StoNotificationRules with @(
    UI: {
        HeaderInfo: { TypeName: 'Notification rule', TypeNamePlural: 'Notification rules',
                      Title: { Value: rule_name }, Description: { Value: rule_code } },
        SelectionFields: [ rule_code, station_code, channel, is_active ],
        LineItem: [
            { Value: rule_name,        Label: 'Rule',       ![@UI.Importance]: #High },
            { Value: rule_code,        Label: 'Trigger',    ![@UI.Importance]: #High },
            { Value: station_code,     Label: 'Station',    ![@UI.Importance]: #High },
            { Value: threshold_hours,  Label: 'Threshold (h)', ![@UI.Importance]: #Medium },
            { Value: channel,          Label: 'Channel',    ![@UI.Importance]: #High },
            { Value: recipient_role,   Label: 'Role',       ![@UI.Importance]: #Medium },
            { Value: recipient_emails, Label: 'Emails',     ![@UI.Importance]: #Low },
            { Value: quiet_hours_from, Label: 'Quiet from', ![@UI.Importance]: #Low },
            { Value: quiet_hours_to,   Label: 'Quiet to',   ![@UI.Importance]: #Low },
            { Value: daily_digest,     Label: 'Digest',     ![@UI.Importance]: #Low },
            { Value: is_active,        Label: 'On',         ![@UI.Importance]: #High }
        ],
        Facets: [
            { $Type: 'UI.ReferenceFacet', Target: '@UI.FieldGroup#NRule',
              Label: 'Rule' }
        ],
        FieldGroup#NRule: { Data: [
            { Value: rule_name,        Label: 'Rule' },
            { Value: rule_code,        Label: 'Trigger' },
            { Value: station_code,     Label: 'Station (empty = all)' },
            { Value: threshold_hours,  Label: 'Threshold (hours)' },
            { Value: channel,          Label: 'Channel' },
            { Value: recipient_role,   Label: 'Recipient role' },
            { Value: recipient_emails, Label: 'Recipient emails' },
            { Value: quiet_hours_from, Label: 'Quiet hours from' },
            { Value: quiet_hours_to,   Label: 'Quiet hours to' },
            { Value: daily_digest,     Label: 'Daily digest' },
            { Value: is_active,        Label: 'On' },
            { Value: notes,            Label: 'Notes' }
        ]}
    }
);

// ===========================================================================
// TITLES, VALUE HELPS AND THE WORDS THAT EXPLAIN A BLANK
// ===========================================================================
//
// EVERY ANNOTATE BLOCK BELOW SITS AFTER EVERY ENTITY, which is not tidiness.
// An entity declared between an annotation and the entity it belongs to
// CAPTURES that annotation - silently, and it still compiles. It cost two
// debugging rounds on 9 Dec 2026, surfacing as a draft that had quietly
// stopped existing.

annotate StoTrackerService.StoTrackers with {

    sto_number @title: 'STO No.'
        @Common.QuickInfo: 'The S/4 stock transport order this fuel moves on. EMPTY ON EVERY ROW TODAY: FuelSphere does not post the STO chain yet, which is what the PENDING_STO status says.';
    sto_item   @title: 'STO Item';
    sto_status_s4 @title: 'STO status in S/4'
        @Common.QuickInfo: 'What S/4 last reported about the document: CREATED, IN_PROGRESS once a goods issue has posted against it, COMPLETED when fully delivered. Read from S/4, never derived here - deriving it would give FuelSphere a second opinion about another system document.';

    status @title: 'Status'
        @Common.QuickInfo: 'Where this transfer has reached. PENDING_STO means no stock transport order exists yet, which is a system gap rather than a missing step at the station.'
        @Common.ValueListWithFixedValues: true
        @Common.ValueList: {
            CollectionPath: 'StoStatusCodes',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: status, ValueListProperty: 'code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'name' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'description' }
            ]
        };

    traffic_light @title: 'Traffic light'
        @Common.QuickInfo: 'Green on track, amber needs watching, red needs action. The thresholds behind it are configurable per carrier, which is why the reason beside it names the rule that applied.'
        @Common.ValueListWithFixedValues: true
        @Common.ValueList: {
            CollectionPath: 'StoTrafficLights',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: traffic_light, ValueListProperty: 'code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'name' }
            ]
        };

    traffic_light_reason @title: 'Why'
        @Common.QuickInfo: 'The rule that fired and the figures it fired on. Written out because the thresholds differ per carrier, so a reader cannot work back from the colour to the reason.';

    criticality @UI.Hidden;
    is_open @title: 'Open';
    gi_pending @title: 'GI pending';
    gr_pending @title: 'GR pending';
    variance_out @title: 'Variance out of tolerance';
    invoice_pending @title: 'Invoice pending';

    order_number @title: 'Fuel order';
    flight_number @title: 'Flight';
    flight_date @title: 'Flight date';
    sector @title: 'Sector';
    tail_registration @title: 'Tail';
    carrier_code @title: 'Carrier';
    aibt @title: 'On-blocks (AIBT)'
        @Common.QuickInfo: 'Actual in-block time. The clock the ticket expectation runs from: amber once no ticket has arrived this many hours after it.';

    station_code @title: 'Station'
        @Common.ValueList: {
            CollectionPath: 'Stations',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: station_code, ValueListProperty: 'iata_code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'airport_name' }
            ]
        };

    receiving_plant @title: 'Receiving plant';
    plant_source @title: 'Receiving plant resolved from'
        @Common.QuickInfo: 'STATION_PLANT_MAP where a per-carrier mapping exists, AIRPORT_MASTER where the station plant answered instead, NONE where neither did. A blank plant beside a filled one reads as a data error at that station; this says which it is.';
    supplying_plant @title: 'Tank farm plant'
        @Common.QuickInfo: 'The plant the fuel is issued OUT of - the tank farm, which is frequently a different plant from the station receiving it. That difference is the whole point of a stock transfer.';
    supplying_storage_loc @title: 'Supplying storage location';
    tank_farm_code @title: 'Tank farm';

    into_plane_mode @title: 'Into-plane arrangement'
        @Common.QuickInfo: 'Who puts the fuel in the wing: SUPPLIER, THIRD_PARTY or SELF. A DIFFERENT QUESTION from whose fuel it is - an airline-owned tank at a station where a third party drives the truck is the ordinary case.';
    into_plane_agent_name @title: 'Into-plane agent';
    into_plane_agent_code @title: 'Agent code';
    into_plane_contract_no @title: 'Handling contract';
    into_plane_contract_line @title: 'Handling contract line';

    fo_quantity @title: 'FO quantity'
        @Common.QuickInfo: 'What the fuel order planned, which is what the stock transport order is raised for.';
    fo_uom @title: 'Unit';
    sto_quantity @title: 'STO quantity'
        @Common.QuickInfo: 'What the stock transport order was committed for. The same as the FO quantity until somebody revises it - the order holds what was planned and this holds what was committed, and overwriting one with the other would make a real variance disappear.';
    sto_quantity_source @title: 'STO quantity from'
        @Common.QuickInfo: 'FUEL_ORDER where nobody has touched it, REVISED where it was updated through the action. A revised figure survives re-derivation.';
    actual_quantity @title: 'Actual uplift'
        @Common.QuickInfo: 'The SUM across every ticket against this order. One STO can be drawn down by several uplifts, and showing the latest ticket alone would understate a two-bowser uplift and produce a variance that is an artefact of how many trucks came.';
    actual_uom @title: 'Unit';
    variance_qty @title: 'Variance';
    variance_pct @title: 'Variance %';

    ticket_number @title: 'Fuel ticket';
    gi_number @title: 'GI document'
        @Common.QuickInfo: 'The goods issue material document, movement type 351, out of the supplying plant. PER TICKET, not per STO: one STO can be drawn down by several uplifts and each draw is its own document. Open it in MB03 with the document and its year.';
    gi_year @title: 'GI year';
    gi_date @title: 'GI date';
    gr_number @title: 'GR document'
        @Common.QuickInfo: 'The goods receipt material document, movement type 101, as expense into the aircraft. MB03 needs the year as well - a material document number is unique only within its year.';
    gr_year @title: 'GR year';
    gr_date @title: 'GR date';
    gr_accounting_doc @title: 'GR accounting document'
        @Common.QuickInfo: 'The FI document the goods receipt raised, which is a different number from the material document: that one opens in MB03, this one in FB03. Null on every row - the posting service does not return it.';

    into_plane_accrual @title: 'Into-plane accrual'
        @Common.QuickInfo: 'NULL ON EVERY ROW, and the accrual basis beside it says why: no into-plane rate exists anywhere in this schema to compute it from. A zero here would read as an uplift that cost nothing to put in the wing.';
    royalty_accrual @title: 'Royalty accrual'
        @Common.QuickInfo: 'NULL ON EVERY ROW. There is no royalty rate in this schema - the only royalty in the model is the name of a GL account role on the defuel side.';
    accrual_currency @title: 'Currency';
    accrual_basis @title: 'Accrual basis'
        @Common.QuickInfo: 'NO_RATE_SOURCE where no rate could be found, CONTRACT_RATE where one was, MANUAL where somebody entered the figure. This field is how a reader tells "nothing accrued" from "nothing to accrue it from".';
    into_plane_invoice_no @title: 'Into-plane invoice';
    into_plane_invoice_status @title: 'Invoice status';
    royalty_invoice_no @title: 'Royalty invoice';

    error_message @title: 'S/4 message'
        @Common.QuickInfo: 'The message from the failed posting, kept verbatim rather than summarised.';
    delivery_completed @title: 'Delivery completed'
        @Common.QuickInfo: 'Set through the action, never typed, and refused before a goods receipt has posted: until it does, the fuel is in transit between plants on the books and completing the row would take it off every open-items list while the stock is nowhere.';
    delivery_completed_at @title: 'Completed at';
    delivery_completed_by @title: 'Completed by';

    sto_created_at @title: 'STO created';
    amber_since @title: 'Amber since';
    last_derived_at @title: 'Last updated'
        @Common.QuickInfo: 'When this row was last re-derived. ON THE SCREEN AND NOT HIDDEN: the row is a stored derivation, there is no scheduler in this system, and a reader is entitled to know how stale the judgement in front of them is.';
    last_notified_at @title: 'Last notified';
    notification_count @title: 'Notifications raised';

    material @title: 'Material';
    account_assignment @title: 'Account assignment category'
        @Common.QuickInfo: 'The S/4 category - K - that says this STO line is consumed against a cost object rather than put into stock. A document attribute, not an account: FuelSphere determines no GL account anywhere.';
    cost_centre @title: 'Cost centre'
        @Common.QuickInfo: 'Read from COST_CENTER_MAPPING by station and date, highest priority first. Blank where the station is not mapped, which is a configuration fact and not a derivation failure.';
    cost_centre_name @title: 'Cost centre name';
    company_code @title: 'Company code';
    profit_centre @title: 'Profit centre';
    over_delivery_pct @title: 'Over-delivery tolerance %';

    ageHours @title: 'Age (h)'
        @Common.QuickInfo: 'Hours since the STO was created. Computed on every read rather than stored, so it is accurate and NOT FILTERABLE - an age written into a column is wrong one second later and a filter on it would be meaningless.';
    amberHours @title: 'Hours in amber';
    ruleName @title: 'Threshold rule';
    ruleSource @title: 'Rule resolved from'
        @Common.QuickInfo: 'CARRIER where a rule names this carrier, DEFAULT where the catch-all rule applied, CARRIER_MASTER where the carrier delivery tolerance answered, FALLBACK where nothing was configured and the built-in numbers applied.';
};

annotate StoTrackerService.StoTrackerEvents with {
    seq @title: '#';
    event_at @title: 'When';
    event_type @title: 'What'
        @Common.QuickInfo: 'STATUS, LIGHT, QTY_UPDATE, DELIVERY, RETRY or NOTIFIED. One table serves the timeline and the change log because they are one list read two ways.';
    from_value @title: 'From';
    to_value @title: 'To';
    actor @title: 'Who'
        @Common.QuickInfo: 'The user, or SYSTEM. A derivation triggered by somebody saving a ticket is the system doing it: an auditor asking who completed a delivery must not be shown the name of whoever happened to save a ticket that re-derived the row.';
    detail @title: 'Detail';
};

annotate StoTrackerService.StoTrackerNotifications with {
    rule_code @title: 'Rule';
    triggered_at @title: 'Raised';
    channel @title: 'Channel';
    recipients @title: 'To';
    subject @title: 'Subject';
    body @title: 'Message' @UI.MultiLineText;
    outcome @title: 'Outcome'
        @Common.QuickInfo: 'QUEUED on every row. NOTHING IS DELIVERED - this system has no mail destination, no Work Zone channel and no Event Mesh binding - and SUPPRESSED where a rule quiet-hours window held it. Writing SENT would be a claim about a delivery nobody made.';
    outcome_detail @title: 'Detail';
};

annotate StoTrackerService.StoTrackerRules with {
    rule_name @title: 'Rule';
    carrier_code @title: 'Carrier'
        @Common.QuickInfo: 'Leave empty for the rule every carrier falls back to. A rule naming a carrier beats the empty one - specificity before priority.'
        @Common.ValueList: {
            CollectionPath: 'Carriers',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: carrier_code, ValueListProperty: 'carrier_code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'carrier_name' }
            ]
        };
    variance_tolerance_pct @title: 'Variance tolerance %'
        @Common.QuickInfo: 'Amber beyond this. Left empty, the carrier master delivery tolerance applies - the same number the delivery reconciliation uses, so one quantity comparison is not judged two ways.';
    over_delivery_pct @title: 'Over-delivery tolerance %'
        @Common.QuickInfo: 'Red beyond this. Two numbers and not one: a variance outside what the contract allows is a conversation, a variance outside what S/4 will accept on the STO is a document that will not post.';
    ticket_due_hours @title: 'No ticket after on-blocks (hours)';
    gr_due_hours @title: 'GI posted, no GR within (hours)';
    invoice_open_days @title: 'Into-plane invoice open (days)';
    amber_escalate_hours @title: 'Notify after amber for (hours)';
    valid_from @title: 'Valid from';
    valid_to @title: 'Valid to';
    notes @title: 'Notes' @UI.MultiLineText;
    is_active @title: 'Active';
};

annotate StoTrackerService.StoNotificationRules with {
    rule_code @title: 'Trigger'
        @Common.QuickInfo: 'ERROR, RED, AMBER_AGED or PERIOD_END. PERIOD_END is declared and raised by nothing: a period-end sweep needs a scheduler and this system has none.';
    rule_name @title: 'Rule';
    station_code @title: 'Station'
        @Common.QuickInfo: 'Leave empty to notify for every station. A coordinator at one station must not be told about a red STO at another.'
        @Common.ValueList: {
            CollectionPath: 'Stations',
            Parameters: [
                { $Type: 'Common.ValueListParameterInOut',
                  LocalDataProperty: station_code, ValueListProperty: 'iata_code' },
                { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'airport_name' }
            ]
        };
    threshold_hours @title: 'Threshold (hours)';
    channel @title: 'Channel'
        @Common.QuickInfo: 'EMAIL, FIORI or EVENT_MESH. NONE OF THE THREE IS CONFIGURED in this system, so the channel decides what the log says was attempted, not what was sent.';
    recipient_role @title: 'Recipient role';
    recipient_emails @title: 'Recipient emails';
    quiet_hours_from @title: 'Quiet hours from';
    quiet_hours_to @title: 'Quiet hours to'
        @Common.QuickInfo: 'A window that wraps midnight is handled: 22:00 to 06:00 is what a station actually enters. A notification raised inside it is logged SUPPRESSED rather than dropped, so the morning reader can see the system knew at 03:00.';
    daily_digest @title: 'Daily digest';
    notes @title: 'Notes' @UI.MultiLineText;
    is_active @title: 'On';
};
