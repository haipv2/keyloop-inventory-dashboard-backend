# Project Description

$PROJECT_NAME (brdgx) is a cross-border money exchange / payments platform. It lets customers send and
receive FX payments, tracks orders through compliance and settlement, and pays out to receiving banks —
operated through an internal ops portal and a customer-facing portal:

- **Customer onboarding & KYC** — customers verify their identity (including Singapore MyInfo integration)
  before placing FX orders.
- **FX order lifecycle** — customers create exchange orders; ops staff review, apply compliance checks, and
  track orders through to settlement in the ops portal.
- **Payout** — approved orders are paid out to receiving banks via payout provider integrations (e.g. OCBC).
- **Channel integration** — connects to external payment/settlement networks (e.g. Ripple xCurrent) for
  cross-border transfers.
- **Reporting & analytics** — generates operational and compliance reports across orders and accounts.
- **Scheduled processing** — background jobs handle exchange-rate updates, order receipts, compliance-document
  processing, and notifications.

Keep this mission in mind for code and design decisions: features should prioritize correctness of money
movement (orders, ledger, payouts), auditability/compliance (KYC, verification, reporting), and clarity for
ops staff handling time-sensitive financial operations.
