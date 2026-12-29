# VFM-20261229-018 — QA report

- PR #7 (429850d88256def88341de180075aa46c07a935b), with existing fractional seek steps preserved.
- VFM 1.0.1 package: 2288342 bytes, SHA-256 8f6a40c6cb9a5fb6c6911da3ae91697696d2934c329538da3a72f674c617ff16.
- Package verification passed; 85 unit tests, 25 browser tests, voice bridge and Chromium 38 passed; one optional live HTTPS test skipped.
- Regression fixture: 79 positive / 121 negative votes invalidate a featured item; expired recommendation pool is refreshed on return; failed refresh never displays the unfiltered Filmix shelf.
- Verified updated app bundle on LG against the QA package. The user confirmed manual carousel QA and approved publishing on 2026-12-29. The previous stable 1.0.0 package remains available for rollback.
