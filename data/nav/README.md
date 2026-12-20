# VATFLOW navigation data (FAA NASR / CIFP)

Pre-processed US enroute navigation data for route expansion in FCA Builder and Tower Departures.

## Rebuild

```bash
node scripts/build-nav-data.mjs --faa-cycle 2026-11-26
```

Current data: AIRAC 2612, effective 26 Nov 2026. Fixes, navaids and preferred
routes come from the FAA NASR CSV for the requested cycle; enroute airways and
SID/STAR procedures come from the same-cycle FAA CIFP
(`https://aeronav.faa.gov/Upload_313-d/cifp/CIFP_YYMMDD.zip`, parsed by
`scripts/lib/cifp.mjs`). If that CIFP is not published yet the build falls
back to @squawk airways/procedures. Use `--cifp /path/to/FAACIFP18` to build
from a local CIFP file.

Next cycles: 2613 = 2026-12-24, 2701 = 2027-01-21 (NASR 56-day).

Fallback (prior @squawk-only snapshot):

```bash
node scripts/build-nav-data.mjs
```

Optional local NASR CSV override:

```bash
node scripts/build-nav-data.mjs --nasr-dir /path/to/CSV
```

Include `FIX_BASE.csv` or `FIX.csv`, `NAV_BASE.csv` or `NAV.csv`, `AWY_BASE.csv` or `AWY.csv`, and optionally `PFR_BASE.csv` or `PFR.csv` for preferred routes.

## Files

| File | Purpose |
|------|---------|
| `meta.json` | NASR/CIFP cycle dates, AIRAC cycle, counts, CONUS bbox |
| `fixes.json` | Named fixes → `[[lat, lon], ...]` (multiple candidates when duplicated) |
| `navaids.json` | Navaid identifiers → coordinates |
| `airways.json` | Airway designation → ordered waypoint chain |
| `procedures.json` | SID/STAR identifiers → fix sequences |
| `preferred.json` | `DEP|ARR` → route string (from PFR when available) |
| `sid-runways.json` | ICAO → `{ SID: [runway, ...] }` published runway transitions |
| `sid-rnav.json` | ICAO → `[SID, ...]` RNAV SIDs (CIFP route type 4/5/6/F/M/S), for the Taxi Sequencer's 10° rule — rebuild with `node scripts/build-sid-rnav.mjs` after each nav cycle |
| `runways.json` | ICAO → `[[end, lat, lon, hdgTrue, lengthFt], ...]` runway thresholds |
| `approaches.json` | ICAO → `{ runway: [{id, type, name}], CIRCLING: [...] }` instrument approaches from the CIFP (no minima) — rebuild with `node scripts/build-approaches.mjs` after each CIFP cycle |

## Taxi-estimation data

`sid-runways.json` and `runways.json` back the IDST taxi-time estimate and its
departure-runway configuration. They are built separately from the NASR set:

```bash
node scripts/build-sid-runways.mjs     # from procedures.json, no network
node scripts/build-runway-index.mjs    # from OurAirports runways.csv
```

`runways.json` covers every 4-letter ICAO ident worldwide (~7,400 airports,
712 KB raw / ~265 KB gzipped). Coordinates are rounded to 4 decimal places —
about 11 m, far finer than a taxi estimate needs.

Rebuild `runways.json` when airports open, close, or renumber runways; there is
no cycle to track it against. `shared/taxi-runways.js` falls back to fetching
the OurAirports CSV live if the file is missing, so a stale build degrades to
slower rather than broken.

## Approach data

`approaches.json` lists the instrument approaches at each US airport (4-letter
ICAO idents: K, P, TJ/TI, NS; FAA local ids such as `1G3` and copter courses
such as `R027` are left out), from the approach records (PF) of the FAA CIFP:

```bash
node scripts/build-approaches.mjs                  # cycle from meta.json cifpCycleDate
node scripts/build-approaches.mjs --cycle 261126   # downloads CIFP_261126.zip
node scripts/build-approaches.mjs --cifp /path/to/FAACIFP18
```

The procedure identifier gives the type and runway (`parseApproachId` in
`scripts/lib/cifp.mjs`): I ILS, L LOC, B LOC BC, X LDA, U SDF, J GLS, R RNAV (GPS),
H RNAV (RNP), P GPS, D VOR/DME, S and V VOR, T TACAN, N NDB, Q NDB/DME, then the
runway and a variant letter (`R09RY`, `Q07-Z`). Circling-only procedures (`VOR-A`,
`RNVA`, `LDA-C`) are under `CIRCLING`. The route type column of the final-approach
records wins over the first letter. An ILS chart also gives a `L` (LOC) entry.

The CIFP has **no minima**. `shared/approach-minima.js` holds TYPICAL values
(`TYPICAL_MINIMA`) and `wxVsApproaches` (tests `node scripts/test-approach-minima.mjs`);
the real minima are on each chart. The CIFP can't tell whether an RNAV (GPS)
approach has LPV minima: it is judged on LNAV, with an "LPV if published" verdict beside it.

## Runtime

Loaded lazily by `shared/route-engine.js` on first route resolution.

Duplicate fix names are disambiguated by choosing the candidate nearest the previous route anchor.
