# Minimum Vectoring Altitude charts

`<FAC>.json` holds the FAA's Minimum Vectoring Altitude (MVA) chart for one approach control, for the Approach page's
"below the MVA" heads-up (`shared/approach-mva.js`). `index.json` lists every facility with its bounding box
`[west, south, east, north]` and which charts it has.

Source: the FAA's public MVA charts in AIXM 5.1, https://aeronav.faa.gov/MVA_Charts/AIXM/. Only the
`<FAC>_MVA_FUS3.xml` (3 NM radar separation, terminal) and `<FAC>_MVA_FUS5.xml` (5 NM) files are used; center charts
(`Z??_TAV.xml`) and charts without a FUS number (`L30_LAS_MVA.xml`, `ZHN_OGG_MVA.xml`, ...) are not. When a facility has
several files for one chart (`DAB_MVA_FUS3_2026_v2.xml`), the newest in the listing is taken.

Each file: `{fac, src, fus3, fus5, files, built}`. `fus3` / `fus5` are lists of sectors `{n, ft, r}` (or null): `n` is
the FAA's sector name, `ft` the MVA in feet MSL, `r[0]` the outline and `r[1..]` holes, each a flat
`[lon, lat, lon, lat, ...]` list without the closing point. Coordinates are rounded to 4 decimals and simplified
(Ramer-Douglas-Peucker, 0.0005 degrees, about 50 m), so lines can be off by that much.

## Rebuild

```bash
node scripts/build-mva-data.mjs                  # downloads the list and every chart
node scripts/build-mva-data.mjs --dir <folder>   # from charts saved in a folder (with the listing as index.html)
node scripts/build-mva-data.mjs --only PCT,A80   # just these facilities
```

The FAA updates the charts irregularly, one facility at a time, with no fixed cycle. Rebuild every few months, or
when a facility's chart is known to have changed. Tests: `node scripts/test-approach-mva.mjs`.

Not a safety system: VATSIM altitudes are the pilot's indicated altitude, and CRC's STARS may already show MSAW.
