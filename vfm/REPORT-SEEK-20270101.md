# Native seek stall investigation — 2027-01-01

Status: **root playback failure is not resolved**. The changes in this branch improve
failure handling, not the underlying Filmix/webOS transport. Do not merge as a
complete fix for seeking without a successful physical-TV regression.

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

## Verification
90 unit tests + 28 browser tests passed (one external live test skipped).
The new browser test emulates a stalled seek with misleading media events.
The defensive change has NOT been installed on the TV and has NOT been merged
into main. The original regression remains open.

## Next test
Compare a current authenticated web-player request and the VFM request at the
same quality and source, including Range behavior and the native pipeline
response, without exposing signed media URLs, account data or credentials.
Only release after actual seeking on the TV works, including pause, resume,
quality changes and repeated backward seeks.