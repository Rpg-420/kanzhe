# Ideas Backlog

Everything proposed so far in one place — the owner has "کلی ایده" of their own
to add; this file is the shared parking lot. Each idea carries a one-line
rationale and, where relevant, the measured evidence that shaped it.

## Product ideas

1. **Archive-first honesty** (core principle) — playback from verified real
   files only; chart/discovery sources feed a download-request pipeline when
   audio is missing. No previews, no dead links, no fabricated data anywhere.
2. **Synced lyrics** — LRC + LRCLIB + (frared) transcription; karaoke highlight,
   romanization for Persian, word-by-word later.
3. **Queue that survives everything** — cross-device queue/position via account;
   "continue on phone where desktop left off".
4. **Playlist porting** — paste a Spotify/YTM/Deezer playlist link; match into
   our archive by ISRC/fuzzy (SongMirror pattern measured: MIT license, clean).
5. **Listen Together** — rooms with shared queue + voice chat optional.
6. **Personal Wrapped** — year-in-music (counts, minutes, top artists) computed
   from real PlayEvents only.
7. **Family/profiles** — kids profile hides explicit; per-profile insights.
8. **Access-first design** — the fastest Persian music search on the web:
   skeleton normalization + typo-tolerant + artist autocomplete < 50ms.

## Technical ideas

9. **sourcer plugin ABI** — one interface; community can PR new sources without
   touching core. Run ledger + health endpoints are part of the contract.
10. **Download-task pipeline** — tracks lacking audio become resumable tasks
    (retry, backoff, source rotation), fulfilled by any crawler that later
    finds the file. Admin sees exactly what is missing and why.
11. **Multi-bitrate ladder** — store measured 320/128/64 URLs per track when the
    source offers them (measured patterns from RJ/Nex1); player auto-downgrades
    on poor networks.
12. **PWA offline** — Cache Storage pinning with an explicit "pinned" metaphor
    (a pin button, not a hidden cache).
13. **Media routing** — direct vs gateway per domain kept as config (the
    DOMESTIC/FILTERED lesson): a source's CDN is a routing decision, not code.
14. **Honest metrics** — every dashboard number traces to a table; absence is a
    state ("bytes not tracked"), never invented.

## Platform/me

15. **Telegram bot** — browse/search/queue from chat where the API key is set.
16. **Smartwatch remote** (**watch** play/pause/skip) 🔮
17. **Car mode** — large targets + steering-friendly controls 🔮
18. **Open data export** — one-click JSON export of the whole library (safety
    net against lock-in beyond our control).

## Non-goals

- Hosting/rehosting third-party audio on our servers — we store metadata and
  sync logic; files stay at their origin hosts.
- Any fabricated numbers in UI (playcounts/trends must come from real events).
