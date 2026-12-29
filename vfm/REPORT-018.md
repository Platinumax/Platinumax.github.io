# VFM-20261229-018 — local QA only

- Source: PR #7, 429850d88256def88341de180075aa46c07a935b. Preserved existing local fractional seek steps from b8b42ca and metadata 1.0.1. Main and stable 1.0.0 unchanged; no push or publication.
- Build: io.github.platinumax.vfm_1.0.1_all.ipk, 2288342 bytes, SHA256 8f6a40c6cb9a5fb6c6911da3ae91697696d2934c329538da3a72f674c617ff16.
- Verification: npm run verify passed; 85 automatic tests passed; browser 25 passed, 1 optional live HTTPS case skipped; voice bridge passed; Chromium 38 packaged application tests passed.
- Carousel scenario: browser fixture confirms 79 positive / 121 negative votes remove the item from the recommendations when detail is opened; refresh after expired 30-minute TTL; failed refresh does not show unfiltered shelf. Real Filmix rating still awaits owner QA.
- LG: normal developer-install call did not return a result and installed asset had not changed. Compared all other 20 packaged application/service files with installed files; all matched. Safely replaced only index.html via the previously authorized root SSH connection. Backup /media/developer/temp/vfm-index-pre-carousel-20261229.html. New installed SHA256 c8237b3bb3419b82d9322a76d290eb245f2367e7758d6a0e6f767b39067e4409; prior SHA256 3294490e6a3dd5519faf0830ee1caeecded37fb477abfad15cc0e0b5af4252ac. No changes to session, history, storage or app metadata.
- Close and launch commands issued; LG did not return foreground confirmation. Owner informed to close/reopen VFM if needed. 
- Status: BLOCKED / LIVE_QA_REQUIRED; updated installed file confirmed, foreground and owner acceptance not confirmed. Do not publish.

