import assert from "node:assert/strict";
import {
  parseMvaAixm, detectAxisOrder, mvaAt, chartMvaAt, mvaAlerts, mvaExempt,
  MVA_NOISE_FT, FINAL_NM, DEPARTURE_NM,
} from "../shared/approach-mva.js";

// A small handmade AIXM file: other prefixes than the FAA's, one lon-lat sector with a hole, one lat-lon sector.
const xml = `<?xml version="1.0"?>
<msg:AIXMBasicMessage xmlns:msg="http://www.aixm.aero/schema/5.1/message" xmlns:g="http://www.opengis.net/gml/3.2" xmlns:a="http://www.aixm.aero/schema/5.1">
 <msg:hasMember><a:Airspace g:id="1"><a:timeSlice><a:AirspaceTimeSlice>
  <a:name>TST-A</a:name>
  <a:geometryComponent><a:AirspaceGeometryComponent><a:theAirspaceVolume><a:AirspaceVolume>
   <a:minimumLimit uom="FT">3000</a:minimumLimit><a:minimumLimitReference>MSL</a:minimumLimitReference>
   <a:horizontalProjection><a:Surface srsName="urn:ogc:def:crs:OGC:1.3:CRS84"><g:patches><g:PolygonPatch>
    <g:exterior><g:LinearRing><g:posList>-77 38 -76 38 -76 39 -77 39 -77 38</g:posList></g:LinearRing></g:exterior>
    <g:interior><g:LinearRing><g:posList>-76.6 38.4 -76.4 38.4 -76.4 38.6 -76.6 38.6 -76.6 38.4</g:posList></g:LinearRing></g:interior>
   </g:PolygonPatch></g:patches></a:Surface></a:horizontalProjection>
  </a:AirspaceVolume></a:theAirspaceVolume></a:AirspaceGeometryComponent></a:geometryComponent>
 </a:AirspaceTimeSlice></a:timeSlice></a:Airspace></msg:hasMember>
 <msg:hasMember><a:Airspace g:id="2"><a:timeSlice><a:AirspaceTimeSlice>
  <a:name>TST-B</a:name>
  <a:AirspaceVolume><a:minimumLimit uom="FL">25</a:minimumLimit><a:minimumLimitReference>MSL</a:minimumLimitReference>
   <a:Surface srsName="urn:ogc:def:crs:EPSG::4326"><g:PolygonPatch>
    <g:exterior><g:LinearRing><g:posList>38.4 -76.6 38.4 -76.4 38.6 -76.4 38.6 -76.6</g:posList></g:LinearRing></g:exterior>
   </g:PolygonPatch></a:Surface></a:AirspaceVolume>
 </a:AirspaceTimeSlice></a:timeSlice></a:Airspace></msg:hasMember>
 <msg:hasMember><a:Airspace g:id="3"><a:AirspaceTimeSlice><a:name>BAD</a:name>
  <a:minimumLimit uom="XX">10</a:minimumLimit>
  <g:PolygonPatch><g:exterior><g:posList>-77 38 -76 38 -76 39</g:posList></g:exterior></g:PolygonPatch>
 </a:AirspaceTimeSlice></a:Airspace></msg:hasMember>
</msg:AIXMBasicMessage>`;

const parsed = parseMvaAixm(xml);
assert.equal(parsed.length, 3);
const [a, b, bad] = parsed;
assert.equal(a.n, "TST-A");
assert.equal(a.ft, 3000);
assert.equal(a.ref, "MSL");
assert.equal(a.rings.length, 2);                                   // outline + hole
assert.deepEqual(a.rings[0], [-77, 38, -76, 38, -76, 39, -77, 39]); // closing point dropped
assert.equal(b.ft, 2500);                                          // FL25 -> feet
assert.deepEqual(b.rings[0].slice(0, 2), [-76.6, 38.4]);           // lat lon swapped to lon lat
assert.equal(bad.ft, null);                                        // unknown unit: no MVA, never guessed

// Axis order: numbers first, srsName when the numbers can't tell, lon lat by default.
assert.equal(detectAxisOrder([-77.2, 38.9, -77.1, 39.0]), "lonlat");
assert.equal(detectAxisOrder([38.9, -77.2, 39.0, -77.1]), "latlon");
assert.equal(detectAxisOrder([144.8, 13.5]), "lonlat");            // Guam: a value over 90 is a longitude
assert.equal(detectAxisOrder([13.5, 144.8]), "latlon");
assert.equal(detectAxisOrder([10, 20], "urn:ogc:def:crs:EPSG::4326"), "latlon");
assert.equal(detectAxisOrder([10, 20], "urn:ogc:def:crs:OGC:1.3:CRS84"), "lonlat");

// Sectors in the stored form.
const A = { n: "TST-A", ft: a.ft, r: a.rings };
const B = { n: "TST-B", ft: b.ft, r: b.rings };
const HIGH = { n: "HIGH", ft: 5000, r: [[-77, 38.8, -76.8, 38.8, -76.8, 39, -77, 39]] };
assert.equal(mvaAt([A], 38.2, -76.8).n, "TST-A");
assert.equal(mvaAt([A], 38.5, -76.5), null);                       // in the hole
assert.equal(mvaAt([A, B], 38.5, -76.5).n, "TST-B");               // the hole is another sector
assert.equal(mvaAt([A], 40, -76.5), null);
assert.equal(mvaAt([A, HIGH], 38.9, -76.9).n, "HIGH");             // overlap -> highest
assert.equal(mvaAt([HIGH, A], 38.9, -76.9).n, "HIGH");
assert.equal(mvaAt(null, 38.9, -76.9), null);

// FUS3 where it covers the point, FUS5 elsewhere.
const F5 = { n: "WIDE", ft: 4000, r: [[-78, 37, -75, 37, -75, 40, -78, 40]] };
const chart = { fus3: [A, B], fus5: [F5] };
assert.equal(chartMvaAt(chart, 38.2, -76.8).fus, 3);
assert.equal(chartMvaAt(chart, 39.5, -76.8).fus, 5);
assert.equal(chartMvaAt(chart, 41, -76.8), null);
assert.equal(chartMvaAt({ fus3: null, fus5: [F5] }, 38.2, -76.8).ft, 4000);

// Alerts.
const fl = (o) => ({ cs: "T1", lat: 38.2, lon: -76.8, alt: 3000, gs: 200, hdg: 90, vs: 0, arr: "KXYZ", dep: "KABC", onGround: false, ...o });
const airports = { KXYZ: { lat: 38.2, lon: -76.3, elevFt: 100 }, KABC: { lat: 38.1, lon: -76.95, elevFt: 50 } };
const run = (fs) => mvaAlerts(fs, chart, { airports });

assert.deepEqual(run([fl({})]), []);                                          // at the MVA
assert.deepEqual(run([fl({ alt: 3000 - MVA_NOISE_FT })]), []);                // within the noise
let r = run([fl({ alt: 2500 })]);
assert.equal(r.length, 1);
assert.equal(r[0].kind, "BELOW");
assert.equal(r[0].below, 500);
assert.equal(r[0].mva, 3000);
assert.equal(r[0].sector, "TST-A");
assert.deepEqual(run([fl({ alt: 2500, gs: 40 })]), []);                       // too slow: on the ground
assert.deepEqual(run([fl({ alt: 2500, onGround: true })]), []);

// SOON: descending through the MVA, or flying into a higher sector.
r = run([fl({ alt: 3100, vs: -1500 })]);
assert.equal(r[0].kind, "SOON");
assert.ok(r[0].in > 0 && r[0].in <= 30);
const chart2 = { fus3: [A, HIGH], fus5: null };
r = mvaAlerts([fl({ lat: 38.78, lon: -76.9, alt: 3500, hdg: 0, gs: 250 })], chart2, { airports });
assert.equal(r[0].kind, "SOON");
assert.equal(r[0].sector, "HIGH");
assert.equal(r[0].mva, 5000);
assert.deepEqual(mvaAlerts([fl({ lat: 38.78, lon: -76.9, alt: 3500, hdg: 180, gs: 250 })], chart2, { airports }), []); // flying away
assert.deepEqual(run([fl({ alt: 3100, vs: null })]), []);                     // no vertical speed: level

// Exclusions: on final near the arrival airport, just off the departure airport.
const nearArr = { lat: 38.2, lon: -76.3 - 0.05 };                             // about 2.4 NM from KXYZ
assert.equal(mvaExempt(fl({ ...nearArr, alt: 1500 }), airports), "final");
assert.deepEqual(run([fl({ ...nearArr, alt: 1500 })]), []);
assert.equal(mvaExempt(fl({ ...nearArr, alt: 3500 }), airports), null);       // too high above the airport to be landing
assert.equal(mvaExempt(fl({ lat: 38.2, lon: -76.3 - 0.15, alt: 1500 }), airports), null); // about 7 NM out: checked
assert.equal(run([fl({ lat: 38.2, lon: -76.3 - 0.15, alt: 1500 })])[0].kind, "BELOW");
assert.equal(mvaExempt(fl({ lat: 38.12, lon: -76.95, alt: 800 }), airports), "departure");
assert.equal(mvaExempt(fl({ lat: 38.2, lon: -76.8, alt: 800 }), {}), null);   // no airport data: checked
assert.ok(FINAL_NM > DEPARTURE_NM);

// Order: BELOW first, then SOON.
r = run([fl({ cs: "S", alt: 3100, vs: -1500 }), fl({ cs: "B", alt: 2000 })]);
assert.deepEqual(r.map((x) => x.cs), ["B", "S"]);

console.log("approach-mva: all passed");
