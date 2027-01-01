# Prowlarr plugin for Media Cabinet

A standalone program, in its own repository, that connects to a Media Cabinet server over a WebSocket and acts as a fetcher. Start with `docs/media-cabinet.md`. The contract is in `docs/plugin-protocol.md` and `docs/http-api.md`, with schemas in `reference/openapi.json`. Decisions and what's next are in `docs/plan.md`.

TypeScript that Node 24 runs as it is, without runtime dependencies or a build step. Check with `pnpm check`, `pnpm test`, and `scripts/dev-stack.mjs test` (end to end, needs Docker). Release names that were read wrong go in `test/match.test.ts`. Style as in Media Cabinet's web UI: no semicolons, single quotes, 100 columns, braces always.

- Media Cabinet's source is normally checked out next to this folder, in `../media_cabinet`. It's a separate project: read it, don't change it from here. If the docs here and its code disagree, the code is right; fix the docs here.
- A working plugin to compare with is `../media_cabinet/examples/watched-folder/plugin.mjs`.
- The plugin only talks to the server through the protocol and the four HTTP endpoints it's allowed. Never read the server's database or use an admin API key.
- Never send a Prowlarr download link or API key to Media Cabinet: not in a result's `id`, `url` or `note`, nor in an error message. See `docs/design-notes.md`.
- Secrets come from the environment or the plugin's settings. Don't commit or log them.
- Try it with `scripts/dev-server.mjs -- <command>`: a throwaway server with the plugin added and titles in Wanted (`docs/development.md`). `dev-data/` holds real keys: don't print or commit it.
