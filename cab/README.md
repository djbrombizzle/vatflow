# cab/ - the Tower Cab's airport code, for cab-view.html

Copies from the VATFLOW Tower Cab (github.com/djbrombizzle/msfs-tower-cabs,
`towers/vatflow-cab/package/html_ui/Pages/VCockpit/Instruments/VatflowTower/common/`). Don't edit them here:
change the cab and copy them again, so the cab and the web Cab View build the same airport.

| File | What the Cab View uses it for |
| --- | --- |
| `store.js` | `VatflowStore` (localStorage in a browser): OpenStreetMap airports built once are kept |
| `site.js` | `VatflowSite`: which airport (`?apt=`), its data, the field elevation from the FAA towers |
| `osm-airport.js` | airports that aren't bundled, built from OpenStreetMap (Overpass) |
| `airports/KATL.js`, `airports/KDCA.js` | the bundled airports (OpenStreetMap contributors, ODbL; OurAirports) |
| `towers.js` | tuned cab positions (eye height and the front window's heading) |
| `faa-towers.js` | every US control tower and its height (FAA Digital Obstacle File) |

Copied from msfs-tower-cabs a635748 (osm-airport.js: runway pieces merged when twr-ops.js is loaded; the Overpass 200-with-an
error page). The 3D view itself is this repo's `shared/cab-view-3d.js` and `shared/cab-view-core.js`.
