# Prowlarr plugin for Media Cabinet

A separate program that connects to a [Media Cabinet](docs/media-cabinet.md) server as a fetcher: it searches Prowlarr for episodes and movies, gets the result an admin picks, and hands the finished file over.

Status: episodes, movies and season packs work, with qBittorrent as the download client. It only searches when asked; searching by itself is next. Tested with a mock indexer, not yet with real ones.

[docs/setup.md](docs/setup.md) says how to run it. To work on it:

```sh
pnpm install                  # only for checking types; the plugin has no dependencies
pnpm check && pnpm test       # types, and tests with stand-ins
scripts/dev-stack.mjs test    # against a real server, Prowlarr and qBittorrent; about 2 minutes
```

## Docs

- [docs/setup.md](docs/setup.md): running it for real
- [docs/media-cabinet.md](docs/media-cabinet.md): what Media Cabinet is, and the words it uses
- [docs/plugin-protocol.md](docs/plugin-protocol.md): the connection, settings, search, pick and cancel
- [docs/http-api.md](docs/http-api.md): reading wanted items, reporting progress, importing files
- [docs/development.md](docs/development.md): running a server to develop against
- [docs/plan.md](docs/plan.md): what's decided, how it works, and what's next
- [docs/design-notes.md](docs/design-notes.md): things to get right with Prowlarr and torrents
- [reference/openapi.json](reference/openapi.json): the schemas of all of it, for generating types
