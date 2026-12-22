# 快速校准向导 Implementation Plan

**Goal:** A `/calibrate` wizard that walks the user through a basal check, fixed meals and food-free corrections, then proposes ICR/ISF values that are saved only after the user confirms.

**Spec:** `docs/superpowers/specs/2026-12-22-quick-calibration-design.md`

**Architecture:** Pure logic in `src/engine/calibrate.ts` (conditions, allowed doses via `predict()`, per-test values, summary, proposal). Rows in a new Dexie table `calibTests` behind the Repository. A Pinia store `calibrate` starts/finishes/aborts tests in one `repo.transaction`. `CalibratePage.vue` plus two components render it. Copy lives in `src/ui/calibrate.ts`.

## Global Constraints

- `predict()` is the only glucose model; every offered dose passes the low-glucose check under the pessimistic parameters.
- `now` is always a parameter in `engine/`. Pages use the repository only through stores.
- Params are saved only through `profile.setParams(..., 'calibrated', now)` after a confirm dialog.
- CGM readings are not read anywhere in this feature.
- 375px wide, tap targets ≥ 44px, copy in plain Chinese, computed numbers say 「约」.

## Review Focus

- A low abort must never lead to a proposal that means more insulin.
- Saving twice from the same tests must not tighten a coefficient past 25% of the value in force when the tests began.
- A dose, meal or exercise recorded during a test voids it, but the test's own dose and meal do not.
- A backup without `calibTests` (v1, v2) still imports, and `replace` clears the table.
- Double taps on start/finish write one set of records.

## Tasks

- [x] 1. `src/engine/calibrate.ts` + `tests/engine/calibrate.test.ts`
- [x] 2. Data: `schema.ts` (v3), `db.ts` (version 4), `repo.ts`, `backup.ts` + data tests
- [x] 3. `src/stores/calibrate.ts` + `tests/stores/calibrate.test.ts`
- [x] 4. `src/ui/calibrate.ts` + `tests/ui/calibrate.test.ts`
- [x] 5. `CalibratePage.vue`, `components/calibrate/*`, route, settings entry, trial-page banner + page tests
- [x] 6. Docs (user guide, README, CLAUDE.md); full tests, build, browser check at 375px
