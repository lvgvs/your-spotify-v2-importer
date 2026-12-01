# your-spotify-v2-importer

A standalone, self-hosted companion web app for safely importing **Spotify Extended Streaming History** (`Streaming_History_Audio_*.json` or `my_spotify_data.zip`) into **[your_spotify](https://github.com/Yooooomi/your_spotify)** V2 without modifying upstream `your_spotify` code.

Designed for Spotify's 2026 Development Mode Web API limits (where batch `/v1/tracks?ids=...` and `/v1/artists?ids=...` endpoints are unavailable) with strict data integrity, backup/undo/restore gates, and bilingual **English / Turkish** UI.

## Key Features

- **Exact V2 Schema Compatibility:** Validates the target V2 MongoDB migrations before writing, omits `genresFetchedAt` on new artists so `your_spotify` V2's own MusicBrainz genre enrichment runs naturally, and mirrors V2's 30-second near-duplicate cleanup rules so imported plays are never silently deleted on startup.
- **Safety Gates & Recovery:**
  - Explicit destination user & linked Spotify account selection discovered directly from the V2 database (never guesses or defaults to admin).
  - Pre-import gate requiring the `your_spotify` server container to be stopped (while MongoDB stays running) to prevent concurrent write/cleanup races.
  - Full verified pre-import database backup, post-restart readback verification, **Undo** (removes only plays inserted by the job), and full **Restore** from backup.
  - Fail-closed metadata validation: refuses relinked IDs, local tracks, malformed graphs, or conflicting album metadata.
- **Legal Spotify Web API Optimizations:**
  - **V2 MongoDB Pre-Read:** Reuses complete, validated `tracks`, `albums`, and `artists` already present in your V2 database at 0 Spotify calls (while preserving artist profile photo lookups when photos are missing).
  - **Optional Fast Mode (Spotify OAuth PKCE):** Optionally sign in with your own Spotify account (memory-only PKCE S256 token, never required) to pre-fill matching tracks and artist photos from `/me/tracks`, `/me/albums`, owned/collaborative `/me/playlists` → `/playlists/{id}/items`, `/me/following?type=artist`, and `/me/top/{tracks|artists}` (`long_term`, `medium_term`, `short_term`) using exact Spotify ID matches only.
  - **Album-Grouped Bulk Fetching:** Groups uncached tracks (`>= 3` per normalized album/artist) and expands them via `GET /v1/albums/{id}/tracks?limit=50` (exact Track ID match, no `market=` parameter, single-track fallback for edition mismatches).
  - **Album-Level Cover Deduplication & Resilient 429 Handling:** Deduplicates missing-cover seed refreshes per album, preserves artist profile photos (`GET /v1/artists/{id}`), distinguishes daily `QUOTA_EXCEEDED` vs short rolling-window `429` responses, honors HTTP-date and >24h `Retry-After` headers (+60s buffer), persists `/api/token` 429 cooldowns across restarts, and applies adaptive pacing backoff.
- **Single Persistent `/data` Volume:** All uploaded jobs, cached Spotify catalog metadata, settings, and pre-import backups live under one `/data` mount.

## Quick Start (Docker)

1. See [`compose.example.yaml`](compose.example.yaml) for attaching the importer sidecar to your `your_spotify` V2 MongoDB network.
2. Create a host data directory owned by UID `1000` (`node`):
   ```bash
   mkdir -p ./importer-data && chmod 700 ./importer-data
   ```
3. Build and start the container:
   ```bash
   docker build -t your-spotify-v2-importer:local .
   ```
4. Open the web UI (`http://localhost:8787`), choose your `your_spotify` user and linked Spotify account, upload your Extended Streaming History files, and follow the 5-step guided flow.

> **Write-target safety guard:** By default, `src/write-policy.js` restricts database writes to isolated test/sandbox database targets (`YSV2_SANDBOX_WRITES=1`) to prevent accidental writes to production databases. Review `src/write-policy.js` carefully before pointing this tool at a live production database, and always test on a disposable copy first.

## Spotify Developer App Setup

1. Create a free app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) (tick **Web API**).
2. Add `http://127.0.0.1:8888/callback` as a Redirect URI.
3. Paste your **Client ID** and **Client Secret** in Step 2 of the importer UI.
4. *(Optional)* Use **Fast Mode** in Step 2 to pre-fill tracks and artist photos from your own Spotify library before falling back to Client Credentials lookup.

## Development & Tests

Requires Node.js `>= 22`. All unit tests run completely offline using mocks and temporary directories:

```bash
npm ci
npm test
```

## License

[MIT](LICENSE)
