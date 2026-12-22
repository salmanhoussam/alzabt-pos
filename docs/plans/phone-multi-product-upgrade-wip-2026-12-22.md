# Phone multi-product and upgrade — work in progress

Date: 2026-12-22. Owner: Salman. Implementation: Abu Abbas. **Not ready to merge, install or ship.**

## Owner's target

Start from the existing evaluation installer as the only legacy build in scope. Keep the POS on the same installation/data identity, and add easier phone product entry: name, price, image, description, barcode, then the other fields. A single phone pairing must eventually support multiple products. A new installer is acceptable; no preference for a risky binary patch.

## Source and upgrade identity

- Baseline source `e81d89a0a47c3bbe9ac9368c3cf060e174329f03`; the installed evaluation build was built from `8b59ca78fa15257fe577c94767b3582f647c3e05`. The checked Git diff contains only `.github/workflows/windows-delivery.yml`.
- The preserved evaluation installer EXE SHA-256 is `05d4f7cbc66ff3d7a795e63bcecbf746fbc12545d882be61321167ef89cc766e`.
- Existing source is NSIS per-user with `appId=com.alzabt.pos`, `productName=Alzabt POS`, version `0.1.1`, `publish=null`. The custom uninstall hook intentionally retains the ledger. A new installer over the existing installation is the proposed path; actual in-place upgrade and data retention remain unproved for the new candidate. Preserve identity and test the exact old EXE -> exact new EXE on a disposable profile. Do not infer that a version/identity change or binary-only patch is safe.
- The previous Windows delivery run had Upgrade A fail; preserve that evidence and do not label the upgrade passed without a new actual test. No production installation, database access, patch or migration has occurred.

## Current product behavior

The source already separates a 10-minute pairing invitation and a 60-minute paired cap. A successful product save closes the session. Its one-save guard is also its replay protection. `PhoneSessionBridge` has one staged photo, which is cleared when the session ends; simply removing the one-save guard could duplicate a product and attach the old photo to the next product. Desktop dialog state also treats one save as terminal.

## Work completed locally

1. Phone form reordered; 50 page tests and 158 related phone tests passed on the pre-migration revision. A synthetic Chrome browser interaction using mocked routes passed. No real phone or installer test.
2. Owner approved a database migration **only on this branch and only for synthetic tests**. Provisional migration 23 introduces `phone_product_requests`; it is included in the verified-backup row count. The experimental server, bridge and phone page are integrated only behind `PhoneSessionBridgeDeps.multiProduct`; production wiring does not enable it. The migration itself is present in the branch's normal migration chain, so do not launch this build against a real ledger.
3. A request receipt is inserted inside `PosService.savePhoneProduct`'s existing product+photo transaction when a trusted caller supplies a request key/fingerprint. Same key/fingerprint returns the prior product; conflicting fingerprint is refused. Legacy calls without a request are unchanged. Synthetic migration v22→v23, restart, unique-key, transaction rollback, snapshot, service replay and refusal tests passed.
4. The explicit schema-v22 legacy ownership gate currently reports 2 failures (`expected 23 to be 22`) **before its underlying test body runs**. This is not a pass and the old upgrade behavior is unobserved under that gate. Preserve the checks and deliberately reconcile the frozen historical v22 fixture and the new v23 upgrade coverage; do not merely alter an expected count to make CI green.
5. Synthetic loopback test through the real bridge, service and SQLite saved two products and two receipts in one session, replayed the first without creating a duplicate, and refused a conflicting replay. A headless Chrome test using the real page, listener, bridge and synthetic SQLite saved two items, reset the form, and proved the first image did not appear on the second. Photo normalization was stubbed; no physical phone, installed application, or production codec was exercised.
6. A separate synthetic populated v2-to-v23 migration test verifies sales, sale lines, voids, ledger non-emptiness, integrity and reopen. It does not replace the W4 legacy ownership gate or an installed old-version upgrade. No claim about full historical coverage or CI is made.

## Mandatory integration decisions and remaining work

- **Migration 23 is provisional:** Merchant Intelligence has an unintegrated candidate that also allocates 23. Resolve the combined migration order and the INV-1/MI coordination before merge; do not ship two different migration-23 checksums. Any renumbering must include upgrade, restore, backup, rollback and pinned coverage.
- Review the experimental per-product request key across the phone, server and transaction. The listener accepts identical in-session request replay, rejects conflicting body and stale media, and refuses an unexpected prior durable receipt. Extend tests for delayed/overlapping uploads, ambiguous outcomes and restart before enabling it. The UI stops rather than inviting retry after an ambiguous save.
- Retain one-phone binding, permission checks inside the transaction, hard clock expiry, cancellation, no broad IPC proxy, request caps, safe handling of disconnects and no automatic authorization extension. `EDIT_PRODUCT` remains single-save.
- The experimental bridge reports an in-session saved product as `claimed` with its ID so the desktop refreshes without closing. Review and test multiple saves between polls, completion, cancel and unknown-outcome handling.
- Add real-socket and service tests: two products, photo isolation, delayed/overlapping uploads, concurrent/replayed saves, conflicting payload, response loss, authority revocation, cancel/timeout/restart, and explicit finish. Run the existing phone and upgrade tests without hiding failures.
- Review exact candidate + schema by an independent reviewer, test a synthetic old-profile upgrade with the exact old/new installers, backup/restore and rollback; run a real owner phone walkthrough. Only then decide shop use.

## State

Local WIP on `abbas/phone-product-entry-20261222`; see Git HEAD for the exact commit. No product push, CI dispatch, real installation, shop data operation or product merge. The setup above is a prototype and does not yet enable multiple products in production wiring.
