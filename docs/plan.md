# Plan

Status, Jan 1, 2027: phases 1 and 2 are built, and tested against Prowlarr 3.2.1 and qBittorrent 5.3.2 with a mock indexer. They haven't been used with real indexers. Phase 3, searching by itself, isn't designed yet.

## Phase 1

An admin presses Find on an episode or movie, sees torrents from Prowlarr, and picks one. The plugin gives it to qBittorrent, reports progress, and imports the video when it's done. Cancel works, and so does restarting the plugin halfway.

Not in it: season packs (phase 2), searching by itself (phase 3), Usenet, other download clients, archives.

## Decisions

| | Decided | Why |
| --- | --- | --- |
| Who downloads | The plugin gives the torrent to the client itself | Prowlarr's own grab doesn't say which torrent it became, and only works for 30 minutes after the search |
| First client | qBittorrent 5.2 or newer | 5.2 added API keys, and an answer with the added torrent's ID. Older ones need a login and guesswork |
| Unasked | Only Find for now; phase 3 | A wrong choice costs more; needs rules for choosing |
| Season packs | One torrent, one job for each episode | Each episode is reported, imported and cancelled by itself |
| Files of a pack | Only those of the chosen episodes are downloaded | Saves time and space. The torrent then seeds only those |
| Reading release names | Code, no language model | Most names are regular, and a wrong number means a wrong import. Names it can't read are logged, to learn from |
| Language | TypeScript on Node 24, no runtime dependencies | It has a WebSocket client that sends headers, and runs TypeScript as it is. |

Rust was the alternative, to share Media Cabinet's file name parser. That ties this repository to a crate that isn't published, to save about 400 lines.

## How it works

**Search**
- List Prowlarr's enabled torrent indexers, and send each its own request at the same time. One request for all of them only answers when the slowest is done.
- Several requests to one indexer go one after the other, as Prowlarr spaces them out, by about 2 seconds here. The most useful go first.
- Stop at 25 seconds and answer with what there is. If every indexer failed, answer with error `3`, not an empty list.
- Search by title, season and episode, or title and year. Prowlarr asks each indexer in the way it understands.
- Check each release's name against the item, and drop those with another title, year, season or episode. Log how many and why.
- Merge the same torrent from several indexers. Sort by closeness to `cutoff_height`, then seeders; those without seeders go last.
- A name with a country, such as "The Office US", may be another series: it's shown after the others, with a note.
- Make up a random `id`, and keep the release under it in memory for a day. After that, or a restart, a pick answers with error `1`.

**Pick**
- Save the job, answer `{}`, then do the rest. A second pick of the same result for the same item changes nothing. Another result for an item that's under way is refused.
- The plugin fetches the torrent through Prowlarr's link, without following redirects blindly: it may be a file, or a redirect to a `magnet:` address. That link holds Prowlarr's API key, so it never goes to qBittorrent, the server or the log.
- Work out the info hash before adding, and add it with a category. If qBittorrent already has the torrent, use it, and remember that it isn't ours.

**Progress**
- Ask qBittorrent every 5 seconds about all jobs in one request. Report when something changed, and at least every 15 minutes, since a report expires after an hour.
- No seeds is a message, not a failure. Missing files, an error, or a torrent removed in qBittorrent is a failure.

**Import**
- Choose the video from the list of files, once before adding the torrent (if that has the list) and again when it's done: the largest with a video extension that isn't a sample or extra, and for an episode has the right number. The plugin needs no access to the files.
- Map the path to the server's, then `POST /imports` with `hardlink`, never `move`. The torrent keeps seeding under qBittorrent's own limits.
- If the plugin stopped during an import, a 409 on the second try means it had finished. On a first try it's a failure.

**Cancel**
- Remove the torrent and its files only if the plugin added it and no other job uses it. Then remove the report.

**Jobs** are in SQLite (`node:sqlite`), in a folder from `PLUGIN_DATA_DIR`.

The settings are in `src/settings.ts`, and explained in [setup.md](setup.md).

## Phase 2: season packs

Get a whole season, or the episodes that are missing from one, out of one torrent. Media Cabinet's side is in [plugin-protocol.md](plugin-protocol.md#packs).

**Search**
- Find on an episode asks each indexer for the episode and for its season. Releases with only that episode come first, then packs.
- Find missing episodes asks for up to 5 seasons, those with the most to find first; then for the series by title, which is how packs of several seasons turn up; and when 3 episodes or fewer are missing, for each of them. What has the most of the episodes comes first.
- From the name: `S02`, `S01-S03`, `Seasons 1, 2 & 3`, `Complete Series`, `S02E01-E06` and the like. What doesn't say which episodes it has, such as `S02 Part 1`, is left out and logged.
- "Season 2 - 05" is an episode, and "S01-05" five seasons.
- A year has to be one in which the series ran, as there are series with the same name.

**Pick**
- `fetcher.pick` has only the episodes' IDs, so the series is kept with each result.
- The torrent is added stopped, the files nobody asked for are turned off, and then it starts. A magnet address has to run first to get its list of files, and is told to stop once it has it.
- A file's episodes come from its name, and the season from its folder if the name lacks it. Samples and extras don't count.
- If the files have an episode that Media Cabinet's season doesn't, the pack follows another order, and all of it fails before anything is downloaded. Specials don't count for this, as everyone numbers those differently.

**Import**
- Each file is imported when it's done, one at a time for each pack. If qBittorrent keeps unfinished torrents in another folder, it waits for all of it, as the files move then.
- A double episode is imported once, as both, also when only one was asked for: that's what the file is. It then replaces nothing.

**Cancel**
- One episode: its file is turned off, and the others go on. The last one, or the group: the torrent is removed, unless an episode of it was imported already. Then it goes on seeding that.

## Phase 3: searching by itself

Not designed yet. Nothing looks for wanted items now; the plugin only searches when asked. To work out first: **how it chooses**, as nobody checks it.

- Rules for quality, size, seeds and language, and what to do when nothing fits them
- Only certain matches: no country, nothing guessed
- A pack or single episodes, when several are missing
- Remembering what failed, so that it isn't tried again at each check
- How soon to take something, or wait for better

And how it looks, as a proposal: each indexer's latest releases every 15 to 30 minutes, matched against Wanted, which is a few requests however long the list is; and a search for a few older items at a time, spread over the day. Off unless turned on.

## Later

Usenet, archives, daily shows (named by date), and other download clients.

## To check with real indexers

- How often right releases are left out: look for `unreadable` in the log, and run with `PLUGIN_DEBUG=1` to see all of them.
- Whether packs of several seasons turn up, and what their files are called.
- A pack by magnet address: the mock indexer has no peers to send the list of files, so only the unit tests cover it.
- Whether searching by ID as well finds more, for titles that differ between countries.
- Whether Prowlarr's download link still works long after its search. It looks that way: the link carries what it needs.
