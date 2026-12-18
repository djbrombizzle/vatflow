# ids/ - the tower IDS page for ids.html

`Ids.js`, `Ids.css`, `twr-ops.js`, `dep-seq.js`, `vatflow-taxiseq.js`, `vatflow-datis.js` and `vatflow-hub.js` are
copies from the VATFLOW Tower Cab (github.com/djbrombizzle/msfs-tower-cabs,
`towers/vatflow-cab/package/html_ui/Pages/VCockpit/Instruments/VatflowTower/`: `Ids/` and `common/`). Don't edit
them here: change the cab and copy them again, so the web page and the cab's IDS screen stay the same.
(`vatflow-taxiseq.js` and `vatflow-datis.js` are the cab's bundles of this repo's `shared/taxi-sequencer.js` and
`shared/datis-parse.js`.)

`ids-web.js` is this site's own: it stands in for the cab around them (storage, METAR polling, the Zulu clock,
the strip bay feed that writes `TWROPS_` / `DEPSEQ_` / `OPS_` / `STRIPS_`, runways from `data/nav/runways.json`).
