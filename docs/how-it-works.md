# How it works

Technical notes for contributors. For using the app, see the in-app **Guide**.

## Project layout

```text
index.html   Interface and in-app Guide
js/          App, worker, import, calculations, maps and controls
css/         Styles
images/      Decorative map previews
data/        Public sample history and standalone map-style JSON
scripts/     Sample generator
tests/       Node tests and benchmark
docs/        This document
```

No framework or bundler is needed. MapLibre GL JS supplies the renderer.

## Interface

The map fills the window. The top bar (which unfolds into the settings), Place history and the collapsible date window share one CSS grid above it. On wide desktops, the collapsed date window sits beside Place history; expanded, it spans the bottom below it. Below 760 px the grid collapses to one column, so desktop and phone share all markup and code. `js/dom.mjs` holds the few helpers the interface is built from (element builder, segmented controls, tabs). Text uses the system font, so no font files are requested.

## Import

Supported inputs:

- legacy Google `locations` (Records)
- semantic `timelineObjects`
- phone `semanticSegments` and `rawSignals.position`
- timestamped GeoJSON `Point` features
- the delta-compressed format used by the sample

Gzip is detected automatically. Files are streamed and validated, with a combined limit of five million locations. A failed import keeps the previous history. Locations with the same timestamp, coordinates and device are merged, keeping the richer metadata.

One worker owns the imported history, its spatial and device indexes, and the current filter and selection caches. Panning reuses statistics, quality flags and journey sections; only changed visible geometry is sent to the renderer.

## Measurements

- **Speed:** device-recorded speed is used when its unit is known. Otherwise speed is estimated from nearby locations of the same device and source. Journeys use the speed between consecutive locations, falling back to point speeds when the recording source changes. Gaps over 15 minutes and estimates above 1,000 km/h have no speed.
- **Altitude:** kept in the file's own reference system.
- **Unknown values:** included unless a filter's *Include unknown* is turned off.
- **Distance:** counts displacement beyond the GPS uncertainty of both locations, or integrates short intervals with device speed. In GPS drift mode, stationary locations add no distance.
- **Time in a place:** combines explicit visit durations with accepted consecutive locations less than 15 minutes apart, clipped to the selected dates and hours. Overlaps count once, and gaps under 15 minutes merge stays without adding time.
- **Stationary-time density:** uses recorded visits and intervals of at most 30 minutes between locations within 200 metres.

Place history also clips retained straight track segments to the outline, including crossings with no location recorded inside. Track length uses the same uncertainty, recorded-speed and stationary rules as the map total; display smoothing does not affect it. Average and median speeds use known segment speeds weighted by time inside the outline, including known stops. A fixed histogram gives median speeds a resolution of 0.1 km/h without storing another value per location. Date and measurement filters and journey breaks still apply.

All times and distances are estimates.

## Track quality

Quality flags use one byte per location and are computed before display filters.

- **Outliers** checks all sources of a device together. It removes:
  - physically impossible jumps;
  - sharp detours with implausible acceleration;
  - speed spikes above the typical nearby speed plus the user's allowance.

  For an isolated fix between more precise sources, the speed-spike check also requires a position outside its own stated accuracy. A handover between sources alone is never treated as a spike.
- **GPS drift** adds two things, using the default allowance:
  - It removes short excursions away from a stable position and back.
  - It classifies each location's speed from up to four locations on each side, spread across the context window. Stationary speeds become 0 and uncertain ones become unknown; other speeds are left unchanged. This adds two bits per location.

## Journeys

Journeys connect retained locations across accuracy, measurement and outlier filters. Tracks break at:

- excluded hours
- device boundaries
- dateline crossings
- implausible travel
- gaps over six hours

Lines are simplified below one pixel at the current zoom. **Smooth** draws accuracy-aware cubic curves with bounded detail and falls back to straight lines for dense paths; it never changes measurements. The Points view draws at most 20,000 representative locations in view; counts remain exact.

## Maps

[MapLibre GL JS](https://maplibre.org/) 6.15.0, pinned from jsDelivr, draws every overlay. Google’s existing SDK handles satellite, hybrid and dark roadmap/terrain; Yandex’s SDK handles satellite and hybrid. They load on demand and only the active map follows the camera. Google reuses one map per immutable colour scheme. Other providers use ordinary raster tiles or MapLibre styles. OpenFreeMap Midnight is the default base map; Fiord is also available.

Each style declares its tab and preview label in the catalogue. Tabs are derived from those entries in provider order; raster providers share the attribution/session setup.

OpenTopoMap requires no key. Thunderforest styles use standard raster tiles with the same browser key and Thunderforest/OpenStreetMap attribution. OpenCycleMap, Outdoors and Landscape are in Terrain; Transport Dark is in Dark; the rest are in Roads. The free Hobby plan shares 150,000 tile requests/month across styles without a payment card or surge charges; exceeding quota prompts an upgrade recommendation rather than a hard cutoff. VersaTiles offers Toner for a light, clearly labelled map, Colorful Dark for coloured roads, and Gray Dark for a neutral dark background. Their JSON presets, exported from the public styler on 2026-11-13, load only on selection, use Mercator and preserve source attribution. No additional SDK or style generator runs in the app.

Provider keys in `js/map-config.mjs` are public browser keys. Restrict their APIs, origins and quotas in each provider's console, and keep provider attribution visible. Free allowances are not universal spending caps.

Yandex’s roads, original roads, driving, transit and administrative tiles share the same paced loader. Esri styles, including light/dark hillshade, load directly from its Basemap Styles service with authenticated resources and data attribution; no Esri SDK or request interceptor is used. The Esri key allows basemaps only on `https://kusaku.su` and `http://localhost:8000`, expires on 2027-11-12, and pay-as-you-go is disabled. Azure’s additional night, light-gray and high-contrast styles require its Web SDK or undocumented style substitutions, so they are omitted.

## Sample data

`scripts/create-sample.mjs` streams an export, trims it through the end of the given UTC date, then sorts, deduplicates and writes deterministic gzip. Version 2 stores E7 coordinate and time deltas, plus accuracy, explicit durations, altitude, speed and anonymised device and source metadata when present.

The public sample has 910,311 locations through 2020-04-01. Review what it discloses before changing its source or dates.

## Deployment

GitHub Pages publishes the `master` branch root, with `.nojekyll` and no build workflow. Keep the repository free of `CNAME`: the account site owns `kusaku.su`, and this project is served at `/location-history/`. All app URLs are relative.

Modules and styles are imported with `?v=` cache-busting versions. When a file changes, bump its version in every place that imports it, including `index.html`.
