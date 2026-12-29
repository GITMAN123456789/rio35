# Rio 35

A trail map for the 35 miles around Rio Buena Vista in Needles, California. It runs as a Home Screen app on iPhone and iPad.

## Put it online

1. Create a public GitHub repository and upload everything in this folder, including `.github`.
2. In the repository, open Settings, then Pages, and set Source to **GitHub Actions**.
3. Open the Actions tab, choose Publish, and run it. The first run also downloads the trail and land data, which takes a few minutes.

Your address will be `https://YOUR-NAME.github.io/YOUR-REPOSITORY/`. Any other host with HTTPS works too: it is a folder of plain files with nothing to build.

## Put it on your iPhone or iPad

Open the address in Safari, tap Share, then Add to Home Screen. Allow location when it asks. The trails and land boundaries stay on the device after the first load. Satellite images for places with no signal are under Saved, Maps for no signal.

## Keeping it current

The Publish workflow runs once a month. It fetches fresh trails, BLM routes and land ownership, fills OpenStreetMap's gaps from BLM's inventory, and works out which private tracts to mark. To do it sooner, run it from the Actions tab. After changing any app file, run `node scripts/stamp.mjs` so phones pick up the new version.

If a trail is missing or wrong, fix it on [OpenStreetMap](https://www.openstreetmap.org). It shows up here after the next update, and replaces any gap filler in the same place.

## Where the information comes from

| What | Source |
| --- | --- |
| Trails, roads, gates, places | OpenStreetMap contributors, ODbL |
| Open routes OpenStreetMap lacks | BLM Ground Transportation Linear Features |
| Access roads along the railroad, Goffs to Yucca | Traced from satellite images, in `js/traced.js` |
| Satellite images | Esri World Imagery; USGS for offline use |
| Land ownership | BLM Surface Management Agency. Yellow marks private tracts of 2 square miles or more with few streets |
| Wilderness | Wilderness Connect |
| Elevation | AWS Terrain Tiles (USGS) |
| Needles off-highway streets | City of Needles, network adopted September 2025 |

The map is a planning aid. Signs, gates and landowners on the ground have the last word.

Built with [MapLibre GL JS](https://maplibre.org) and the Barlow typeface. Their licenses are in `vendor` and `fonts`.
