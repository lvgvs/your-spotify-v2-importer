# your-spotify-v2-importer

**English** | [Türkçe README](README.tr.md)

> **AI Disclosure:** This project was authored using AI. Human oversight has consisted of direction, scope/security decisions, and release decisions; the codebase has not been independently reviewed line by line by a human.

A self-hosted web app for importing your **Spotify Extended Streaming History** (`my_spotify_data.zip` or `Streaming_History_Audio_*.json`) into **[your_spotify_v2](https://github.com/razday/your_spotify_v2)** (a fork of [your_spotify](https://github.com/Yooooomi/your_spotify)).

> **Compatibility:** Built specifically for **`your_spotify_v2`**. It does **not** work with the original `your_spotify` because `your_spotify_v2` uses a different database schema (multi-account support and newer migrations). The importer checks your database version before writing and refuses to touch unsupported databases.

## What It Does

Upload the Extended Streaming History archive you requested from Spotify, and the importer walks you through 5 guided steps in your browser (**English** and **Turkish** UI):

1. **Pick your user & Spotify account** directly from your `your_spotify_v2` database.
2. **Upload & analyze** your history ZIP or JSON files (automatically skips short plays under 30s, podcasts/videos, and duplicates).
3. **Fetch song details from Spotify** (album covers, release dates, artist names, and artist profile photos) — resumable across pauses, restarts, and Spotify rate limits.
4. **Review** exactly how many plays, songs, albums, and artists will be imported (plus any unresolvable songs that will be skipped).
5. **Safe import with automatic backup:** verifies that your `your_spotify_v2` server is stopped, creates a full verified database backup, imports your history, verifies the result after you restart `your_spotify_v2`, and lets you **Undo** or **Restore from backup** if anything looks wrong.

## Built for Spotify's 2026 Web API Limits

Spotify removed batch track/artist lookup endpoints in Development Mode, which makes importing years of listening history slow if every song is fetched one by one. This importer minimizes API calls while keeping full album artwork and artist photos:

- **Reuses existing data:** Reads complete tracks, albums, and artists already in your `your_spotify_v2` database and local cache before calling Spotify.
- **Optional Fast Mode (Sign in with Spotify):** Optionally connect your Spotify account to pull matching tracks and artist photos in batches from your Spotify library before fetching the rest.
- **Album-grouped fetching:** When 3 or more uncached songs belong to the same album, fetches the album's tracklist in bulk instead of one request per song.
- **Smart rate-limit handling:** Automatically waits for Spotify's `Retry-After` window (including multi-day daily quota resets), persists cooldowns across restarts, and slows down automatically when Spotify throttles requests.
- **Genre enrichment ready:** Leaves new artists ready for `your_spotify_v2`'s built-in MusicBrainz genre enrichment.

## Quick Start (Docker)

1. Clone this repository and build the image:
   ```bash
   git clone https://github.com/lvgvs/your-spotify-v2-importer.git
   cd your-spotify-v2-importer
   docker build -t your-spotify-v2-importer:local .
   ```
2. Create a data folder for the importer's cache, jobs, settings, and pre-import backups (owned by UID `1000`):
   ```bash
   mkdir -p ./importer-data && chmod 700 ./importer-data
   ```
3. Add the `importer` service from [`compose.example.yaml`](compose.example.yaml) to your `your_spotify_v2` Docker Compose stack (connected to the same network as your MongoDB and `server` containers), adjust `IMPORTER_MONGO_URL`, `IMPORTER_MONGO_DB`, and `IMPORTER_V2_PUBLIC_URL` to match your setup, and start it.
4. Open `http://<your-server>:8787` in your browser and follow the on-screen steps.

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `IMPORTER_MONGO_URL` | `mongodb://mongo:27017` | MongoDB connection URI for your `your_spotify_v2` database |
| `IMPORTER_MONGO_DB` | `your_spotify` | Database name used by `your_spotify_v2` |
| `IMPORTER_V2_API` | `http://server:8080` | Internal URL of your `your_spotify_v2` server (used to check if it is stopped/restarted) |
| `IMPORTER_V2_PUBLIC_URL` | *(optional)* | Public URL of your `your_spotify_v2` web UI (shows an "Open your_spotify" link in the header) |
| `IMPORTER_PORT` | `8787` | Port the importer web UI listens on |
| `IMPORTER_DATA_DIR` | `/data` | Persistent directory inside the container for cache, jobs, settings, and backups |

## Spotify Developer App Setup

To fetch song metadata, album covers, and artist photos from Spotify:

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) (tick **Web API**) (Requires Spotify Premium).
2. Add `http://127.0.0.1:8888/callback` as a Redirect URI.
3. Paste your **Client ID** and **Client Secret** in Step 2 of the importer UI.
4. *(Optional)* Use **Fast Mode** in Step 2 to pre-fill matching tracks and artist photos from your Spotify library (liked songs, saved albums, your own and collaborative playlists, followed artists, and top tracks & artists) before fetching the remaining songs.

## Running Tests

Requires Node.js `>= 22`. Unit tests run offline with mock data:

```bash
npm ci
npm test
```

## License

[MIT](LICENSE)
