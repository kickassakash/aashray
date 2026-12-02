# Tasks: Quote to policy
- [x] T001 identity: tenants, users, scrypt passwords, JWT, seed 3 insurers + demo users
- [x] T002 catalog: consume `tenant.created`, seed products per line, versioning
- [x] T003 catalog: pricing rules for health, motor, travel with breakdown
- [x] T004 policy: create from quote, call payment, consume `payment.succeeded|failed`
- [x] T005 payment: mock settlement after 1.5 s, configurable failure rate
- [x] T006 document: PDF schedule on `policy.issued`
- [x] T007 web: quote comparison, buy, policy detail
- [x] T008 smoke: quotes for 3 lines, buy, policy ACTIVE, PDF present
- [ ] T009 renewals: `policy.renewal_due` 30 days before end date
