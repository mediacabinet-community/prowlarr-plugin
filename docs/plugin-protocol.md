# The plugin protocol

How a plugin and the server talk: JSON-RPC 2.0 over a WebSocket. This is protocol version `1`. The plugin's own requests to the server, for wanted items, progress and imports, go over HTTP instead: see [http-api.md](http-api.md).

## Connecting

1. An admin adds the plugin in Manage → Integrations and gets a token, `mcplugin_…`, shown once.
2. The plugin gets the server's address and that token, for instance from environment variables.
3. It opens `ws://<server>/api/plugin/connect` (`wss://` for an `https` server) with the header `Authorization: Bearer <token>`.
4. It sends `hello` within 10 seconds.

A wrong token is refused with HTTP 401 before the WebSocket opens.

- **Messages**: one JSON object per text frame, at most 1 MB. No batches, no binary frames.
- **IDs**: each side numbers its own requests, so both can have a request `1` open at once. A message with `method` is a request or notification; one without is an answer. Send an answer back with the server's `id` unchanged, as a number.
- **Pings**: the server pings every 30 seconds and drops a connection that stays silent for two. Most WebSocket libraries answer by themselves.
- **Reconnecting** is the plugin's job. Wait longer each time, up to a minute. Nothing missed is sent again: `hello` gives the current settings, and `/wanted` the current list.
- **One connection per plugin**: a new one replaces the old.
- Ignore fields you don't know, and answer unknown methods with error `-32601`.

When the server closes a connection, the close code says why:

| Code | Why | Connect again? |
| --- | --- | --- |
| `1001` | The server is shutting down | yes |
| `1003` | A binary frame was sent | yes, once that's fixed |
| `1008` | The plugin isn't reading its messages | yes |
| `4000` | No `hello` in time | yes, once that's fixed |
| `4001` | The same plugin connected again | no: two copies would keep replacing each other |
| `4003` | The token was replaced, or the plugin removed | no |

## Methods

| Method | Sent by | Kind | Time limit | What it does |
| --- | --- | --- | --- | --- |
| `hello` | plugin | request | | Introduces itself; must come first |
| `plugin.updated` | server | notification | | The settings changed; has the new values |
| `settings.check` | server | request | 10 s | Would these settings work? |
| `fetcher.search` | server | request | 30 s | Find results for an item |
| `fetcher.search_series` | server | request | 30 s | Find results for some of a series' episodes; see [Packs](#packs) |
| `fetcher.pick` | server | request | 10 s | Get this result |
| `fetcher.cancel` | server | request | 10 s | Stop getting this item |

`hello` is the only method a plugin can call. Answers after the time limit are dropped.

`wanted.changed`, which will tell a plugin to read `/wanted` again, is designed but not built. Until then, check `/wanted` from time to time.

## hello

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "hello",
  "params": {
    "protocol": 1,
    "name": "Prowlarr",
    "version": "0.1.0",
    "url": "http://192.168.1.10:9696",
    "capabilities": { "fetcher": { "search": true, "cancel": true } },
    "settings": [
      { "key": "prowlarr_url", "type": "text", "label": "Prowlarr address", "required": true },
      { "key": "api_key", "type": "secret", "label": "Prowlarr API key", "required": true }
    ]
  }
}
```

- `name`, `version`: required, up to 100 characters.
- `url`: optional, a page of the plugin's own that Manage links to. `http` or `https`, up to 500 characters.
- `search`: it answers `fetcher.search` and `fetcher.pick`. `cancel`: it answers `fetcher.cancel`. `packs`: it handles results with several episodes, see [Packs](#packs). Without one, the UI doesn't offer it. A plugin with neither can still work by itself from `/wanted`.
- To change any of this, connect again; a second `hello` on a connection is an error.

The answer:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocol": 1,
    "server_version": "2026.4.0",
    "source": "plugin:4",
    "settings": { "prowlarr_url": "http://prowlarr:9696", "api_key": "…" }
  }
}
```

`source` is what the plugin reports progress as. `settings` has every setting with a value, defaults and secrets included. One that was never filled in is missing, even if it's required, so a new plugin has to cope with that.

`hello` is refused with `-32602` if something in it is invalid (the message says what), and `4` if the server doesn't speak that `protocol`.

## Settings

Manage draws a form from the fields in `hello`, and the server stores the values.

| Type | Value | Notes |
| --- | --- | --- |
| `text` | string | up to 10,000 characters |
| `secret` | string | never sent to a browser; can't have a `default` |
| `number` | number | may have decimals |
| `switch` | true or false | |
| `choice` | string | one of `options`: `[{ "value": "…", "label": "…" }]` |

Each has a `key` (only `a-z`, `0-9` and `_`) and a `label`, and may have `help` (up to 500 characters), `required` and `default`. At most 50 settings, and 100 options for a choice.

Secrets are readable in the server's database and its backups.

**`settings.check`** comes before saving, with all the values as they would be, so settings can only be changed while the plugin is connected. Types, options and `required` have been checked by then. Answer with what's wrong by key, or nothing:

```json
{ "errors": { "api_key": "Prowlarr says this key is wrong." } }
```

An empty `errors` saves them. A plugin with nothing to check can leave the method out (`-32601`). The answer has to come within 10 seconds, so give requests made here a shorter limit.

**`plugin.updated`** has the same content as the answer to `hello`, and comes after saving.

## fetcher.search

Params:

```json
{
  "item": {
    "item_id": 812,
    "kind": "episode",
    "title": "The One with the Example",
    "airs_at": 1767139200,
    "series_id": 790,
    "series_title": "Example Show",
    "number": { "style": "season", "season": 2, "number": 5 },
    "external_ids": [["tmdb", "57243"], ["tvdb", "78804"], ["imdb", "tt0436992"]],
    "best_height": null,
    "cutoff_height": 1080
  }
}
```

- `kind` is `episode` or `movie`. A movie has null for `series_id`, `series_title` and `number`.
- `airs_at` is in Unix seconds: when it aired or came out. Can be null. A movie's year has to be taken from it.
- `number.season` is null where the series' default order has no seasons, and `number` itself can be null.
- `external_ids` is a list of pairs, not an object. For an episode they're the series'.
- `best_height` and `cutoff_height` are the best file it has and what its quality profile asks for; either can be null.
- The item needn't be wanted: an admin can press Find on anything.
- With `packs`, an episode's search also has `series`, next to `item`; see [Packs](#packs).

Answer, best first:

```json
{
  "results": [
    {
      "id": "a81f",
      "title": "Example.Show.S02E05.1080p.WEB-DL",
      "size": 2147483648,
      "height": 1080,
      "audio_languages": ["eng"],
      "subtitle_languages": ["eng", "nor"],
      "note": "Example indexer · 3 days old",
      "url": "https://example.com/details/123"
    }
  ]
}
```

- `id` and `title` are required. `id` is a **string** that comes back with `fetcher.pick`. It passes through the admin's browser, so put nothing secret in it.
- `size` is in bytes and `height` in lines, both **whole numbers**.
- `audio_languages` and `subtitle_languages` are lists of ISO 639 codes, two or three letters (`en`, `eng`), perhaps with a region (`pt-BR`). The server turns them into three-letter ones where it can, and drops what isn't a code. Leave them out when they aren't known. They're only shown: the server doesn't check them against the file, and has no setting for wanted languages.
- `note` is any other text worth showing.
- `url` is a page about the result, opened in a new tab. Only `http` and `https`, up to 2,000 characters; any other is left out.
- Only the first 200 are shown. Titles and notes are cut at 500 characters.
- Nothing found is an empty list, not an error.

One result with a wrong type, such as a number as `id` or a size with decimals, makes the whole answer unreadable, and the admin sees none of them.

## fetcher.pick

Params: the same `item`, and `result_id`. If the item has a file, also `replace`: whether to delete that file once the new one is in, or keep both. Pass it on to `POST /imports`. For a pack there are also `series_id` and `episodes`, and after `fetcher.search_series` there's no `item`; see [Packs](#packs).

Answer with any result (`{}` will do) as soon as the job is accepted, not when it's done. Then report `queued` or `active` over HTTP.

- The same pick may come twice, for instance after a timeout. Treat it as one.
- If the result covers several episodes, report on each of them.
- The result can be old: the page may have been open for hours. If it's no longer known, answer with error `1`.

## fetcher.cancel

Params: `{ "item_id": 812 }`. Stop getting it, clean up, and remove the report (`DELETE`, see [http-api.md](http-api.md)). The server doesn't remove it for you. Answer `{}`. For a whole pack it has `group` instead of `item_id`; see [Packs](#packs).

## Packs

One download that covers several episodes: a few of them, a season, several seasons or a whole series. They're all the same thing here, a result that covers a list of episodes, so several seasons need nothing that one doesn't.

A plugin that can handle them says so with `"packs": true` in its `fetcher` capability. Others get nothing in this section, and Media Cabinet ignores `covers` from them.

### Finding them

- **Find** on an episode works as before, and packs that have the episode may be among the results.
- **Find missing episodes** is a new button, for admins in Edit mode: on a season with episodes missing, and on the series for all of them. It opens the same panel. Where nothing is missing it's called Find, for getting a season again in better quality. The one on the series leaves out specials.

Missing means it's out and has no file, whether it's monitored or not: the admin asked for these. An `offline` episode isn't missing, as its disk may only be unplugged.

The new buttons send `fetcher.search_series`, only to plugins with `packs`. `fetcher.search` stays as it is, and also gets `series`, so that the plugin knows which episodes a pack could have.

```json
{
  "series": {
    "series_id": 790,
    "title": "Example Show",
    "external_ids": [["tmdb", "57243"], ["tvdb", "78804"]],
    "episodes": [
      { "item_id": 811, "title": "Four", "number": { "style": "season", "season": 2, "number": 4 }, "airs_at": 1766534400, "best_height": 720 },
      { "item_id": 812, "title": "Five", "number": { "style": "season", "season": 2, "number": 5 }, "airs_at": 1767139200, "best_height": null }
    ],
    "cutoff_height": 1080
  },
  "find": [812]
}
```

- `series.episodes` is every episode of the series in its default order, also those that aren't out or have a file. A pack may bring any of them, and the plugin needs their IDs.
- `find` is what the admin is looking for: the missing episodes, or all of a season. In `fetcher.search` it's `item`.
- The plugin decides how to look. Searching for each of 40 episodes would take too long and bother the sources, so look for packs first. Results for single episodes are welcome too, with `covers`. The mark of a missing file, `best_height` being null, can also mean that a file's height isn't known; `find` is what counts.
- The time limit is 30 seconds, as for `fetcher.search`.

The panel lists results as the plugin sorted them. Getting everything that's missing with one press, from several results, isn't part of this: it needs rules for choosing.

### What a result covers

A source often says only "season 2", without listing the episodes. So `covers` takes either:

| `covers` | Means |
| --- | --- |
| `{ "seasons": [2] }` | All of season 2 |
| `{ "seasons": [1, 2, 3] }` | All of these seasons |
| `{ "series": true }` | Everything but specials |
| `{ "episodes": [811, 812] }` | Just these, by `item_id` |
| left out | The episode that was searched for |

- `seasons` and `episodes` can be combined: a season and two specials.
- Say what the source says. If it names a season, send `seasons`, not a list of episodes made up from it. That's how Media Cabinet knows it's a season pack.
- Media Cabinet works out which episodes a season has, in the default order, and leaves out those that aren't out yet.
- Seasons that don't exist, and IDs from other series, are ignored. A result with nothing left isn't shown. Neither is one from `fetcher.search_series` without `covers`, or one from `fetcher.search` that covers other episodes only.
- A series without seasons can only use `series` and `episodes`.

The panel then says "Season 2 · 8 episodes, 3 missing", "Seasons 1–3 · 24 episodes, 9 missing" or "S02E05, S02E06 · 2 episodes, 1 missing". Because it's a claim by the source and not a list of files, it can be wrong: see "When the files are known".

### Choosing what to get

Get on a result for one missing episode, or a movie without a file, gets it right away. On a pack, it first asks which episodes:

- **Only S02E05**, when Find was on one episode
- **Missing episodes (3)**, chosen from the start
- **All 8 episodes, also the 5 you have**

The episode that Find was on is always included, also when it has a file. Episodes that a tool is getting already are left out.

When there are files already, it also asks what to do with them:

- **Keep**, chosen from the start. The item then has several versions, and the new one plays first.
- **Delete**, once the new one is in. It warns when those files are better than what `height` says of the result.

`fetcher.pick` then has the choice, for packs:

```json
{
  "result_id": "c90d",
  "series_id": 790,
  "episodes": [
    { "item_id": 811, "replace": true },
    { "item_id": 812, "replace": false }
  ]
}
```

- `item` is there too when Find was on one episode.
- For a result without `covers`, `replace` is next to `result_id` instead, and only there when the item has a file: `{ "item": { … }, "result_id": "a81f", "replace": false }`. That goes for movies too, and for plugins without `packs`.
- Get these episodes and no others, even if the pack has more. A plugin that has to download all of it, for a source that wants that, still imports only these.
- `replace` goes along to `POST /imports` for that episode's file. With true, the old file is deleted once the new one is in place, one episode at a time, so a pack that fails halfway costs nothing. With false, both are kept.
- For a file with two episodes, use `replace` only if it's true for both. The other way round, an old file with two episodes stays until both are replaced.
- Where Media Cabinet says `replace`, it goes before a plugin's own setting for it.

A result for only the episode that Find was on has no `episodes`. After `fetcher.search_series` there are always `episodes`, even if it's one.

### When the files are known

The plugin should compare the files with the episodes before importing any:

- An episode that isn't among them is reported as `failed`: "Not in this pack."
- If the numbers don't fit, such as 13 files for a season of 10, the pack follows another order. Fail all of it and say so. A wrong import of a whole season is much worse than none.
- Import each file when it's done. There's no need to wait for the rest.

### Reporting and cancelling

The plugin reports on each episode, as for one. All those from one pick have the same `group`:

```json
{ "state": "active", "detail": { "progress": 0.4 }, "group": { "id": "job-17", "title": "Example Show · Season 2" } }
```

- `id` is the plugin's own, and different for each pick. `title` is shown. Like the rest of a report, `group` has to be in each one.
- Incoming shows a group as one row, "3 of 8 done", that opens to the episodes. Episode badges and Wanted stay as they are. What's done stays until the rest is, rather than for a day, so that the count is right.
- Report an episode when something changed for it, not all 40 each time.

`fetcher.cancel` with `item_id` stops one episode, and the others go on. Cancel on the group's row sends `{ "group": "job-17" }` instead: stop all that isn't done. Episodes that were imported stay.

## Errors

```json
{ "jsonrpc": "2.0", "id": 7, "error": { "code": 3, "message": "Prowlarr can’t be reached." } }
```

The admin sees the message, after "The plugin says: ", so write it for them. JSON-RPC's own codes work, and these:

| Code | Meaning |
| --- | --- |
| `1` | The result is gone; search again |
| `2` | The plugin isn't set up yet |
| `3` | Something the plugin depends on can't be reached |
| `4` | From the server, to `hello`: it doesn't speak this protocol version |

## Versions

`protocol` only goes up for a breaking change. New optional fields, methods and capabilities don't change it.
