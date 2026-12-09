# Agency store context

Agency accounts expose a compact store summary above the workspace navigation. In the **Intelligence** tab, next actions and current inventory come first, followed by the retail market, placement evidence, and store and neighborhood context. The market and placement sections share two columns on wide screens and stack on phones. Existing store and market links retain their anchors. Linked wholesale opportunity intelligence has its own section.

Store context is a versioned JSON document in `OrganizationAccountOverlay.storeContext`, scoped by organization, account type, and internal Agency ID. It records ownership and chain, store format, buying authority, neighborhood and nearby business mix, and optional area demographics. Each section carries its source and observation date. Sources older than six months are flagged for review. Unknown values remain explicit; names and addresses are not used to guess ownership or customer demographics.

An authenticated non-Taster user in an organization with Agency Intelligence enabled can edit the profile in place. The API validates all enums, dates, URLs, numeric ranges, and provenance; ignores client-supplied audit metadata; and checks the saved version and overlay timestamp before writing. A failed save retains form values. Other overlay fields, including notes, are preserved.

Demographics require geography, data year, source name, HTTP(S) URL, and observation date. These are area measurements, not claims about store shoppers. This release supports sourced team entry; it does not initiate automatic paid research or infer missing context.

Retail market and placement records are loaded for the current organization. The market basket uses other-brand volume in 750 mL equivalents and displays its date and coverage. **Products to investigate** shows measured sell-through where a store previously carried the product and a statewide SKU rate for first-observed placements. Comparable Ohio craft sales link to their sources.

The additive migration adds one nullable JSONB column and is transaction-wrapped. Apply before deploying the application query that reads it.

Placement candidates require active OHLQ status (70), an active portfolio decision for a product still in distribution, and a current statewide store-distribution listing. Eligibility is rechecked against the latest confirmed Ohio inventory. The account panel lists candidates missing from that store’s confirmed assortment and links to the Placement tab scoped to that store.
