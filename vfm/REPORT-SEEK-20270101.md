# Native seek stall investigation — 2027-01-01

Status: **root failure reproduced, identified and fixed in VFM 1.0.5.**
The initial investigation below is retained for context.

## Confirmed root cause and resolution

Filmix now provides two distinct formats: the first player-data reply has
download links (path /dls/) and per-voice player hashes. The website requests a
streaming link by POSTing the selected server-issued hash to
/api/movies/player-link. Its subsequent playback uses /s/ URLs. On the old
download path, HEAD identified the requested 5.56 GB Ultra+ file, but Range
GET identified an unrelated 1.63 GB resource. Seeking above that latter length
returned HTTP 416. The app now follows the website's authorized streaming
handshake, checks its existing subscription entitlement, and loads same-site
episode manifests. It does not fall back to download links on handshake denial.

Physical LG webOS 3 regression: restored PRO+, launched the original affected
movie in Ultra+, sought backward, and jumped from near 5900s to 3400s; playback
continued and clock advanced with readyState 4 and no media error. Switched to
720p and changed voice to dub; native playback continued with the actual
source durations and dimensions. Paused rewind completed without error.

All 8 combinations from the same film (3 voices, 480p through 4K) were verified
from the TV: HEAD 200; first and final byte Range GET 206; per-source total
length, ETag and Last-Modified match in all three responses. No media content
was retained. A multi-season series returned 158 episode/voice tracks across
six voices using /s/ URLs. Existing history was restored after testing.
Tests: 92 unit and 28 browser passed; one optional live browser test skipped.
No credentials, hashes or signed URLs are included in these records.

## Reproduction
- VFM 1.0.4, LG webOS 3.0 / Chromium 38.
- Filmix MP4 can play from the beginning; after a seek, the reported time can
  jump to the request and then stay frozen. At 1080p/Ultra+ the native element
  can report MEDIA_ERR_NETWORK (2); 480p/720p can instead time out.
- Reproduced on two separate movie sources, with a fresh source and after a TV
  reboot. Direct integer-second seek while paused also failed. The official LG
  mediaOption start-time method did not recover the failing source.
- A synthetic HTTPS MP4 already in this repository played and sought normally
  through the same VFM controls. Filmix's website played the same movie in
  guest 480p and resumed at the seek destination in a modern browser.
- The website and VFM were observed using MP4 from the same CDN hostname.
  HEAD / Range HEAD succeeded (200 / 206), which does not prove body delivery.
  A temporary account server preference change did not change the observed
  CDN hostname in VFM; the original setting was restored.
- Thus the evidence points away from fractional-step UI changes and toward
  the interaction between the native media engine and the current streaming
  source. The precise cause remains unconfirmed.

## Guard implemented in this branch
- Keep a requested seek distinct from an actually confirmed playback position.
- Do not clear a seek timeout on misleading canplay/playing events.
- Retry a fresh source at most once during an unresolved playing seek.
- Avoid persisting a failed/unconfirmed position as viewing history.

## Initial guard verification (historical)
90 unit tests + 28 browser tests passed (one external live test skipped).
The new browser test emulates a stalled seek with misleading media events.
The defensive change has NOT been installed on the TV and has NOT been merged
into main. The original regression remains open.

## Original next test (completed above)
Compare a current authenticated web-player request and the VFM request at the
same quality and source, including Range behavior and the native pipeline
response, without exposing signed media URLs, account data or credentials.
Only release after actual seeking on the TV works, including pause, resume,
quality changes and repeated backward seeks.