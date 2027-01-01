# Media Cabinet, for plugin authors

Media Cabinet is a self-hosted media server, an alternative to Plex, Emby and Jellyfin. It streams movies and shows to web, phone and TV apps, and keeps track of the whole collection: what's there, what's missing and what's coming out. The server is written in Rust and stores everything in SQLite; the web UI is React.

It's in early development. Until the stable release, its API may change in ways that need this plugin updated too.

## Where plugins fit

Media Cabinet doesn't get content itself. It knows what's wanted, and other programs get it. Those are **plugins**: separate programs that the server's owner runs. The server doesn't install, start or host them.

A **fetcher** is a plugin that finds and delivers episodes and movies. It's the only kind so far.

```
admin ── Find, pick, cancel ──► Media Cabinet ◄── WebSocket (JSON-RPC) ──► plugin ──► its sources
                                      ▲                                      │
                                      └── HTTP: wanted, progress, import ────┘
```

The plugin always connects to the server, never the other way, so it needs no open port.

Media Cabinet doesn't know where files come from. It sees a title, a size, an opaque ID and perhaps a link to a page. Names of protocols, indexers and download clients stay in the plugin, except in text meant for the admin to read.

## Words

- **Item**: a series, an episode or a movie, with a numeric `item_id`. A fetcher only gets asked about episodes and movies.
- **External IDs**: an item's IDs at `tmdb`, `tvdb` and `imdb`. Which of them it has varies. For an episode, a plugin gets the series' IDs.
- **Ordering**: a series can have several episode orders, such as aired and DVD. The `number` a plugin gets is in the series' default order, which can differ from the one a release is named by.
- **Library**: a collection of movies or series with its own folders. The same title can be in two libraries, as two items.
- **Presence**: `present` (it has a file), `offline` (it had one, which is gone for now) or `absent`.
- **Release**: `released`, `upcoming` or `unannounced`, from the air date.
- **Monitored**: the owner wants this item. A setting per episode and movie.
- **Quality profile**: may have a cutoff, a height in lines such as 1080. A file well below it is wanted as an upgrade.
- **Wanted**: worked out from the above, never stored. An item is wanted when it's monitored and one of these is true, which is its `reason`:
  - `absent`: it's out, and there's no file
  - `offline`: its files are gone. The disk may only be unplugged, so getting it again is often wrong
  - `upgrade`: its best file is below about 70% of the cutoff's height. The margin is there because wide films have fewer lines: a "1080p" film is often 800 tall
- **Acquisition**: a tool's report on getting an item (queued, 40% done, failed). Each tool has its own **source**; a plugin's is `plugin:<id>`.
- **Import**: handing over a finished file. The server names it, puts it in the right folder and links it to the item. The plugin never writes to the library.

## What the admin sees

- **Manage → Integrations**: adds the plugin, shows its token once, whether it's connected, and its settings.
- **Find**: on Wanted, and on episode and movie pages in Edit mode. Shows each plugin's results, with a Get button. The result's title links to its page if it has one. On a pack, it asks which episodes to get, and whether to replace files.
- **Find missing episodes**: on a series and its seasons in Edit mode, for plugins with `packs`. Looks for all of them at once.
- **Manage → Incoming**: everything being fetched, with progress and Cancel; what failed; and what was done in the last day. A pack is one row.
- **Badges** on episodes and movies: the report's `message`, or "In progress" and the like without one.
