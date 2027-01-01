# Developing

```sh
scripts/dev-server.mjs                 # until Ctrl-C; start the plugin yourself
scripts/dev-server.mjs -- <command>    # also runs the plugin; Enter restarts it
scripts/dev-server.mjs --keep          # keeps the last run's database and files
scripts/dev-server.mjs --no-web        # doesn't rebuild the web UI, so it starts sooner
scripts/dev-server.mjs --once -- <command>   # stops when the command does
```

It runs Media Cabinet's own test server, from its source in `../media_cabinet` (`MEDIA_CABINET_DIR` changes that), so it needs what that needs: Rust, Node, pnpm and ffmpeg. The first run also generates test media, which takes a minute or two. It has its own port and data, so it never touches a real server.

- **Address:** `http://127.0.0.1:8531`, and 8532 for the stand-in for TMDB. `CABINET_TEST_PORT` changes the first; the second follows.
- **Account:** `admin`, password `cabinet-test`.
- **The plugin** is already added. It gets `CABINET_URL` and `CABINET_PLUGIN_TOKEN` in its environment. They're also in `dev-data/plugin.env`, for starting it from another terminal or a debugger. The token is new on each run.
- **Wanted** has Big Buck Bunny, Sintel and Tears of Steel, which are real titles and free to share, so Prowlarr can look for them. It also has a few episodes of an invented series, which it won't find.
- **Files** you import go to `data-test/run-8531` in Media Cabinet's folder, and are gone on the next run without `--keep`.

To have the plugin's settings filled in on each run, put them in `dev-data/settings.json`, by key:

```json
{ "prowlarr_url": "http://127.0.0.1:9696", "prowlarr_api_key": "…" }
```

They're sent once the plugin first connects, and checked by it like any others. `dev-data/` is in `.gitignore`: it holds the key as plain text.

To run this plugin:

```sh
scripts/dev-server.mjs -- node src/main.ts
```

Then press Find in Manage → Wanted, pick a result, and follow it in Manage → Incoming.

## Prowlarr and qBittorrent to test with

`scripts/dev-stack.mjs` starts a throwaway Prowlarr and qBittorrent in Docker, and a mock indexer whose torrents really download. Each start is from scratch, so it's the same every time. It needs Docker and ffmpeg.

```sh
scripts/dev-stack.mjs run -- <command>   # all of it, and the dev server with the plugin; Ctrl-C removes it
scripts/dev-stack.mjs test               # the plugin's end-to-end test, on a port of its own (8551)
scripts/dev-stack.mjs up                 # only Prowlarr, qBittorrent and the indexer
scripts/dev-stack.mjs check              # searches and downloads, to see that they work
scripts/dev-stack.mjs down               # stops them and deletes what they had
```

| | Address | |
| --- | --- | --- |
| Prowlarr | `http://127.0.0.1:8533` | no sign-in |
| qBittorrent | `http://127.0.0.1:8534` | no sign-in |
| Mock indexer | `http://127.0.0.1:8535/releases` | what it has |

- **Settings**: `up` writes `dev-data/settings.json` if there isn't one, with the plugin's settings. It never replaces yours. To go back to the mock ones, delete the file.
- **Paths**: qBittorrent sees `/downloads`, and the server sees `dev-data/stack/downloads`, so path mapping is always tested.
- **`--slow`** adds an indexer that takes 40 seconds to search, longer than Media Cabinet waits.
- **Internet**: the mock torrents don't use it, but Prowlarr and qBittorrent fetch updates to their own data.

The releases are at the top of `dev/mock-indexer.mjs`. Searches ignore the year, season and episode, so wrong ones come along, as they do from real indexers. Those with a purpose end in:

| | |
| --- | --- |
| `-MOCK` | right, and downloads in seconds. Sintel's is a folder with a sample and an extra |
| `-SLOW` | takes over a minute: for progress, cancel and restarts. Night Harbor's is a pack of two seasons |
| `-DEAD`, `-MAGNET` | never start: nobody has the files, or not even the file list |
| `-GONE` | the download link fails |
| `-PACKED` | holds only an archive |
| `-PACK` | a whole season, with a sample |
| `-SHORT` | a season without its last episode |
| `-ORDER` | a season with more episodes than it has, so in another order |
| `-WRONG`, `-WRONGYEAR`, `-OTHER` | another title, year or episode, with more seeders than the right ones |

## The image, and releases

`scripts/build-image.sh` builds the Docker image on this machine, as `media-cabinet-prowlarr:local`.

To release, run **Actions → Release → Run workflow** on GitHub. It takes the next number (`v1`, `v2`, …) from the tags, runs the checks, pushes the image to GHCR as that number and as `latest`, and makes the GitHub release. The end-to-end test needs Media Cabinet's source, so it isn't part of that: run `scripts/dev-stack.mjs test` first.

## Keeping these docs current

They describe Media Cabinet as of commit `754be81` (Jan 1, 2027), plus keeping several files per item, which came right after it. In its repository, the sources are:

- `docs/plugins.md`: the design, with reasons
- `crates/core/src/plugins/protocol.rs`: the messages
- `crates/core/src/plugins/mod.rs`: the limits
- `crates/server/src/api/auth.rs`, `plugin_may`: what a plugin may call
- `web/src/api/openapi.json`: the whole API. `reference/openapi.json` here has only the plugin's part of it
