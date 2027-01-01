# The HTTP API, for plugins

Everything is under `<server>/api`. Send the plugin's token with each request: `Authorization: Bearer mcplugin_…`. Bodies are JSON.

A plugin may use these and nothing else; the rest answers 403:

- `GET /wanted`
- `PUT` and `DELETE /items/{item}/acquisition/{source}`, for its own source
- `POST /imports`

`GET /health`, `GET /server-info` and `GET /openapi.json` need no token.

Errors have a status and `{ "error": "…" }`, in words an admin can read. A proxy in front of the server may answer with something else.

| Status | Meaning |
| --- | --- |
| 400 | Something in the request is wrong |
| 401 | The token doesn't work |
| 403 | Plugins can't do that |
| 404 | No such item, or no report to remove |
| 409 | It conflicts with what's there, such as an import whose destination exists |

A body that isn't valid for the endpoint can also give 415 or 422, with plain text.

## GET /wanted

Wanted episodes and movies, by title and then episode order.

| Query | |
| --- | --- |
| `reason` | `absent`, `offline` or `upgrade` |
| `kind` | `episode` or `movie` |
| `in_progress` | `false` leaves out what any tool is working on, `true` gives only that |
| `library_id`, `series_id` | only that one |
| `limit`, `offset` | 100 by default, at most 1000 |

```json
{
  "items": [
    {
      "item_id": 812,
      "library_id": 2,
      "kind": "episode",
      "title": "The One with the Example",
      "series_id": 790,
      "series_title": "Example Show",
      "number": { "style": "season", "season": 2, "number": 5 },
      "airs_at": 1767139200,
      "airs_time_known": false,
      "presence": "absent",
      "release": "released",
      "reason": "absent",
      "quality_profile": "HD 1080p",
      "best_height": null,
      "cutoff_height": 1080,
      "acquisitions": [],
      "external_ids": [["tmdb", "57243"], ["tvdb", "78804"]]
    }
  ],
  "total": 1
}
```

A plugin that gets things by itself should ask for `in_progress=false`, so it doesn't get what another tool is already getting. Failed items are still in that list: remember what failed, or it will be tried again at every check.

## PUT /items/{item}/acquisition/{source}

Says how getting an item is going. `{item}` is its `item_id`, and `{source}` the `source` from `hello`. An episode can also be given by its series and number: `/items/item:790/acquisition/plugin:4?episode=S02E05`. The item needn't be wanted. Answers 204. Each report replaces the last one.

```json
{ "state": "active", "message": "Waiting for the disc", "detail": { "progress": 0.4 }, "expires_in_seconds": 3600 }
```

- `state`, the only required field:
  - `queued`: waiting its turn
  - `active`: getting it
  - `importing`: moving the finished file into place
  - `complete`: done; shown for a day
  - `failed`: gave up; the item is still wanted
- `message`: shown **in place of** the state's name. Without one it says "In progress", which is usually right. For `failed`, say why.
- `detail.progress`: from 0 to 1. Shown as a percentage while `active`, after the message if there is one.
- `group`: `{ "id": "job-17", "title": "Example Show · Season 2" }`, the same in the reports on all episodes of one pack. Incoming shows them as one row. It has to be in every report.
- `expires_in_seconds`: an hour by default, from a minute to a week. After that the report counts as stopped, and Incoming lists it under Failed. Report again before it expires, even when nothing changed.

Progress every few seconds is plenty: each report is an event that open pages refresh on.

**After a restart** the plugin has to pick up its own jobs: `GET /wanted?in_progress=true` shows its reports in `acquisitions`, but only for items that are wanted, and an admin can Find something that isn't. So keep a list of your own.

## DELETE /items/{item}/acquisition/{source}

Removes the report, after a cancel for instance. Answers 204, or 404 if there wasn't one.

## POST /imports

Hands over a finished video file. The server names it, puts it in the right library folder and links it to the item.

```json
{ "path": "/data/downloads/Example.Show.S02E05.mkv", "item": "item:812", "mode": "hardlink", "replace": false, "dry_run": false }
```

- `path`: absolute, **as the server sees it**. In another container, the folder must be mounted at the same path in both. One video file, not a folder or an archive. Files the server doesn't take for video by their extension are refused.
- `item`: `item:<item_id>`. With a series instead, `episodes` says which: `{ "item": "item:790", "episodes": ["S02E05", "S02E06"] }` for a file with two. Without `episodes`, they're read from the file name.
- `ordering`: the order the numbers in `episodes` are in; the series' default if left out.
- `mode`: `hardlink` (default; a copy if it's on another file system), `copy` or `move`. Use `hardlink` or `copy` if something still needs the original file, such as a torrent that's seeding.
- `naming`: `layout` (default) renames it like the rest of the library, `keep` keeps its name.
- `replace`: deletes the files the item already has. Off, they're kept: the new file is added as another version, which plays first. If the layout gives both the same name, the new one gets its resolution or a number added, such as `… - 1080p.mkv`. Importing the very same file again is refused with 409.
- `dry_run`: answers with what would happen, and changes nothing. Useful for finding out if the server can see a path.

Subtitles named after the video come along by themselves.

```json
{
  "file_id": 4021,
  "root_id": 1,
  "path": "Example Show/Season 02/Example Show - S02E05 - The One with the Example.mkv",
  "items": [812],
  "note": "…",
  "sidecars": [],
  "replaced": [],
  "existing": [],
  "transfer": "hardlink"
}
```

`path` is below the library's folder. `transfer` is what was really done.

A copy of a large file can take minutes, and the answer comes when it's done, so don't use a short time limit. The import finishes even if the connection is lost; trying again then gives 409.

For a season's worth of files, import each file on its own.

## In order

1. `PUT` `queued`, then `active` with progress
2. `PUT` `importing`
3. `POST /imports`
4. `PUT` `complete`, or `failed` with the reason

Importing doesn't change the report by itself, so step 4 is needed.
