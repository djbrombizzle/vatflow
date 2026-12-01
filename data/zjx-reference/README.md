# ZJX Reference data (LOAs)

One JSON file per Letter of Agreement between ZJX (or its F11 TRACON) and a neighbour, used by
`zjx-crossings.html` (ZJX Crossings, unlisted) for the inbound / outbound LOA rules shown on
live traffic and in the LOAs view. Same item fields as `data/zdc-reference/README.md`;
`from` / `to` give the direction (`ZTL` → `ZJX` = inbound to ZJX).

- `ZTL-ZJX-LOA.json`: ZTL–ZJX LOA, effective 23 July 2025 (Attachment B route restrictions, prearranged coordination)
- `ZMA-ZJX-LOA.json`: ZMA–ZJX LOA REV 7, effective 10 June 2025
- `ZJX-ZDC-LOA.json`: ZJX–ZDC LOA, effective 1 February 2024 (copied from `data/zdc-reference`, plus `rte` routings)
- `ZHU-ZJX-LOA.json`: ZHU–ZJX LOA, effective 25 December 2023 (terminal areas expanded to their airports from Annex 3)
- `ZJX-ZWY-LOA.json`: ZJX–New York Oceanic LOA, version A, effective 15 June 2020
- `ZJX-TPA-LOA.json`: ZJX–Tampa Approach LOA REV 1, effective 1 February 2025 (`TPA` = Tampa Approach, a ZMA facility)
- `ZMA-F11-LOA.json`: ZMA–Central Florida TRACON LOA REV 1, effective 12 June 2025 (`F11` counts as the ZJX side)

`rte` marks rules with a required routing for the Preferred routes tab: those take priority over the FAA
preferred route, and rules from one LOA in one direction are alternatives to each other.

Qualifiers the matcher can't check ("from ZTL20", "west of DAWWN", RNAV / non-RNAV) are kept
in the title and text. Edit the JSON, then rebuild and test:

```sh
node scripts/build-zdc-reference.mjs zjx
node scripts/test-zjx-sop-match.mjs
```

The ZJX center SOP descent tables live in `shared/zjx-sop-data.js`. The map's sector shapes
are `data/vzjx-sectors.geojson`, built by `python3 scripts/build-vzjx-sectors.py`.
