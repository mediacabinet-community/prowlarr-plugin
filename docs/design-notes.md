# Design notes

What's particular to Prowlarr and torrents. The decisions are in [plan.md](plan.md).

## Things to get right

- **Don't leak the API key.** Prowlarr's download links can contain its API key. A result's `id`, `url` and `note` all reach the admin's browser. Make up an `id`, keep the release in the plugin under it, and use the release's details page as `url`.
- **Searches are slow.** The server waits 30 seconds, and one slow indexer can take longer. Stop at about 25 and answer with what there is.
- **Check that a release is the right item.** Indexers return loose matches. Compare title, year, season and episode before showing a result.
- **Languages are mostly guesses.** Release names say `MULTi`, `NORDiC` or `GERMAN`, or nothing. Send only what the name really says, and leave the lists out otherwise. Preferred languages have to be a setting of the plugin.
- **Subtitle files** come along with an import only if they're next to the video and start with its name (`Movie.en.srt`). Ones in a `Subs` folder have to be moved and renamed first.
- **Numbering differs.** Media Cabinet's `number` is in the series' default order, and a release may use another. Specials and anime are the usual trouble.
- **Paths.** The path the download client gives may not be the one the server sees. A setting that maps one to the other helps, and a `dry_run` import shows whether it's right.
- **Seeding.** Import with `hardlink` or `copy`, never `move`, while the client still needs the file.
- **What's in a download.** Pick the video among samples and extras. Archives have to be unpacked first.
- **Restarts.** Store accepted jobs with their item, the client's ID for the download and its state, so a restart neither loses nor repeats one.
