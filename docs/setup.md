# Setting it up

It needs Media Cabinet 2026.4.0 or newer, Prowlarr with at least one torrent indexer, and qBittorrent 5.2 or newer. It opens no port and needs no access to your files.

1. In Media Cabinet, add a plugin in **Manage → Integrations** and copy its token. It's shown once.
2. Copy `compose.example.yaml` to `compose.yaml`, put `CABINET_PLUGIN_TOKEN=mcplugin_…` in an `.env` file next to it, and run `docker compose up -d`. To run an image you built yourself, run `scripts/build-image.sh` first and set `image: media-cabinet-prowlarr:local`. Without Docker: Node 24, the variables below, and `node src/main.ts`.
3. The plugin now shows as connected in **Manage → Integrations**. Fill in its settings there. They're tried before they're saved.

| Variable | |
| --- | --- |
| `CABINET_URL` | Media Cabinet's address, as the plugin reaches it |
| `CABINET_PLUGIN_TOKEN` | the token |
| `PLUGIN_DATA_DIR` | where it keeps its list of downloads; `/data` in the image, else `./data` |
| `PLUGIN_DEBUG` | `1` logs each release that was left out of Find, and why |

## Folders

Media Cabinet has to see qBittorrent's downloads folder, or it can't import from it. In Docker, that means a mount in Media Cabinet's container.

- **The same path in both** is simplest. Leave both folder settings empty.
- **Different paths**: say qBittorrent saves to `/downloads`, and Media Cabinet has that folder at `/torrents`. Then those are the two folder settings.

A file can be in both the library and qBittorrent without taking double the space, as a hard link. That only works within one file system (for ZFS, one dataset) and one mount in Media Cabinet's container. Otherwise it's copied. So the best place for downloads is a folder next to the library, below the same mount.

## Good to know

- **Seeding**: finished torrents stay in qBittorrent, which stops or removes them by its own limits.
- **Cancel** removes the torrent and its files, unless the torrent was in qBittorrent before the plugin wanted it.
- **Upgrades** are added next to the old file, unless "Replace the old file" is on. When Media Cabinet asks what to replace, as it does for packs, that goes before the setting.
- **Packs**: only the episodes you choose are downloaded. If one of them is half of a double episode, you get both. A double episode in the library isn't replaced by two single files: it stays next to them, and you can delete it yourself.
- **Cancelling a pack** keeps the torrent if an episode of it was imported already, so that it goes on seeding.
- **Nothing found?** The log says how many releases were left out and why. `unreadable` is the right title, with something after it that the plugin can't make sense of.
