// Tests for shared/cab-view-core.js (the Cab View's pure logic). Run: node scripts/test-cab-view.mjs
import assert from "node:assert/strict";
import {
  localXY, createTrack, createSnapper, parseMetar, sunPosition, aircraftClass, tailColor, towerEye, airlineCode, tailLogo, finLogoPlace, DEFAULT_TAIL,
  nearbyPilots, angDiff, KT, HORIZON_S, typeModelCode, nearDetail
} from "../shared/cab-view-core.js";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || "") + ` ${a} vs ${b} (±${tol})`);

// localXY
{
  const xy = localXY({ lat: 33.6367, lon: -84.4281 });
  const p = xy.toLocal(33.6367 + 0.01, -84.4281 + 0.01);
  near(p.n, 1105.4, 1); near(p.e, 926.7, 2);
  const back = xy.toLatLon(p.e, p.n);
  near(back.lat, 33.6467, 1e-9); near(back.lon, -84.4181, 1e-9);
}

// angDiff
assert.equal(angDiff(350, 10), 20); assert.equal(angDiff(10, 350), -20); assert.equal(angDiff(0, 180), 180);

// track: dead reckoning, horizon cap, blending, ground clamp
{
  const tr = createTrack(1000);
  assert.equal(tr.pose(0), null);
  tr.update({ e: 0, n: 0, altFt: 3000, gs: 140, hdg: 90, t: 0 }, 0);
  let p = tr.pose(10000);
  near(p.e, 140 * KT * 10, 0.01, "east after 10 s"); near(p.n, 0, 1e-6); assert.equal(p.onGround, false);
  p = tr.pose(60000);
  near(p.e, 140 * KT * HORIZON_S.air, 0.01, "air capped at horizon");
  // next fix 15 s later, 100 m off the prediction: no jump at once, gone after a few blends
  const pred = tr.pose(15000);
  tr.update({ e: pred.e + 100, n: 0, altFt: 2700, gs: 140, hdg: 90, t: 15000 }, 15000);
  near(tr.pose(15000).e, pred.e, 0.5, "no jump at the update");
  near(tr.pose(15000 + 20000).e, pred.e + 100 + 140 * KT * HORIZON_S.air, 1, "blend gone");
  // descending 300 ft in 15 s -> -20 ft/s, pitch down
  const q = tr.pose(16000);
  assert.ok(q.pitch < 0, "pitch down while descending");
  // the same position again changes nothing
  const before = tr.pose(17000);
  tr.update({ e: 0, n: 0, altFt: 0, gs: 0, hdg: 0, t: 15000 }, 17000);
  assert.deepEqual(tr.pose(17000), before);
}
{
  const tr = createTrack(1000);
  tr.update({ e: 0, n: 0, altFt: 1010, gs: 15, hdg: 0, t: 0 }, 0);
  const p = tr.pose(30000);
  assert.equal(p.onGround, true); assert.equal(p.altFt, 1000); assert.equal(p.agl, 0);
  near(p.n, 15 * KT * HORIZON_S.ground, 0.01, "ground capped at horizon");
  // a jump of a mile (reconnect) is shown at once
  tr.update({ e: 2000, n: 0, altFt: 1010, gs: 0, hdg: 0, t: 31000 }, 31000);
  near(tr.pose(31000).e, 2000, 0.01);
}

// snapper
{
  const s = createSnapper([{ p: [0, 0, 1000, 0], w: 23 }, { p: [500, -300, 500, 300], w: 23 }]);
  let r = s.snap(200, 8, 85);
  near(r.e, 200, 1e-9); near(r.n, 0, 1e-9); near(r.hdg, 90, 1e-9);
  r = s.snap(200, -5, 265);
  near(r.hdg, 270, 1e-9, "follows the line the way the aircraft points");
  assert.equal(s.snap(200, 40, 90), null, "too far from any line");
  r = s.snap(503, 4, 2);                       // at the crossing heading north: the north-south line
  near(r.e, 500, 1e-9); near(r.hdg, 0, 1e-9);
  assert.equal(s.snap(5000, 5000, 0), null);
}

// METAR
{
  let m = parseMetar("KATL 201252Z 29004KT 10SM FEW200 M01/M04 A3016 RMK AO2");
  assert.equal(m.windDir, 290); assert.equal(m.windKt, 4); assert.equal(m.visSm, 10);
  assert.deepEqual(m.layers, [{ cover: "FEW", ftAgl: 20000 }]); assert.equal(m.ceilingFt, null);
  m = parseMetar("KDCA 201252Z 18012G22KT 1 1/2SM BR SCT004 BKN009 OVC020 08/07 A2990");
  assert.equal(m.gustKt, 22); near(m.visSm, 1.5, 1e-9); assert.equal(m.ceilingFt, 900);
  assert.equal(parseMetar("KXXX 201252Z VRB03KT M1/4SM FG VV001 A2990").visSm, 0.25);
  assert.equal(parseMetar("KXXX 201252Z VRB03KT M1/4SM FG VV001 A2990").ceilingFt, 100);
  near(parseMetar("EGLL 201250Z 24012KT 4000 BR BKN012 08/07 Q1012").visSm, 2.49, 0.01);
  assert.equal(parseMetar("EGLL 201250Z 24012KT 9999 FEW030 08/07 Q1012").visSm, 10);
  assert.equal(parseMetar("").visSm, 10);
}

// sun: Atlanta, 21 Jun 2026 at local solar noon (~17:30Z) high in the south; midnight below the horizon
{
  const noon = sunPosition(Date.UTC(2026, 5, 21, 17, 38), 33.64, -84.43);
  near(noon.elevation, 79.8, 1.5); assert.ok(noon.azimuth > 150 && noon.azimuth < 230, "south-ish " + noon.azimuth);
  assert.ok(sunPosition(Date.UTC(2026, 5, 21, 5, 0), 33.64, -84.43).elevation < -20);
  const am = sunPosition(Date.UTC(2026, 2, 20, 11, 45), 33.64, -84.43);     // equinox sunrise: due east
  near(am.elevation, 0, 3); near(am.azimuth, 90, 4);
}

// aircraft classes
assert.equal(aircraftClass("B738", "DAL1").cls, "narrow");
assert.equal(aircraftClass("H/B77W", "UAL1").cls, "heavy");
assert.equal(aircraftClass("B748", "UPS1").cls, "quad");
assert.equal(aircraftClass("CRJ9", "EDV1").cls, "rearjet");
assert.equal(aircraftClass("E75L", "SKW1").cls, "regional");
assert.equal(aircraftClass("DH8D", "JZA1").cls, "turboprop");
assert.equal(aircraftClass("C56X", "EJA1").cls, "bizjet");
assert.equal(aircraftClass("C172", "N123AB").cls, "ga");
assert.equal(aircraftClass("EC35", "N911").cls, "heli");
assert.equal(aircraftClass("ZZZZ", "AAL12").cls, "narrow", "unknown airline type");
assert.equal(aircraftClass("", "N12345").cls, "ga");
assert.equal(aircraftClass("A20N/L", "NKS1").cls, "narrow", "equipment suffix dropped");
assert.equal(tailColor("DAL123"), "#0b2a5b");
assert.equal(tailColor("N123"), DEFAULT_TAIL, "no airline: the default blue tail");
assert.equal(tailColor("ZZZ123"), DEFAULT_TAIL, "made-up airline: the default blue tail");

// airline logos
{
  assert.equal(airlineCode("dal123"), "DAL");
  assert.equal(airlineCode("N123AB"), null);
  assert.equal(airlineCode("DALTEST"), null);
  const idx = { airlines: { DAL: { file: "DAL.png", w: 200, h: 100, tail: "#102030" }, BAD: { file: "BAD.png" } } };
  assert.deepEqual(tailLogo("DAL5", idx), { code: "DAL", url: "data/logos/DAL.png", aspect: 2, tail: "#102030" });
  assert.equal(tailColor("DAL5", idx), "#102030");
  assert.equal(tailLogo("ZZZ1", idx), null, "unknown airline: no logo");
  assert.equal(tailLogo("BAD1", idx), null, "no size: no logo");
  assert.equal(tailLogo("N12", idx), null);
  assert.equal(tailLogo("DAL5", null), null, "index not loaded");
  // a swept fin: root chord 5 m at y 4..., tip chord 1.5 m at y 11.6
  const pos = [];
  for (let k = 0; k <= 10; k++) {
    const f = k / 10, y = 4 + 7.6 * f, le = 30 + 7.6 * f * Math.tan(35 * Math.PI / 180), ch = 5 - 3.5 * f;
    pos.push(0.2, y, le, 0.2, y, le + ch);
  }
  const at = finLogoPlace(pos, 1);
  assert.ok(at && at.y > 7 && at.y < 9, "logo in the middle of the fin " + JSON.stringify(at));
  assert.ok(at.w > 1.5 && at.w <= 3.8 && Math.abs(at.w - at.h) < 1e-9, "square logo fits the chord");
  const wide = finLogoPlace(pos, 4);
  assert.ok(wide.w / wide.h > 3.99 && wide.w < 3.9, "a wide logo is limited by the chord");
  assert.equal(finLogoPlace([0, 0, 0, 0, 0.1, 1], 1), null, "too small");
}

// tower eye
{
  const data = { elevFt: 1026, arp: { lat: 33.6367, lon: -84.4281 }, tower: { lat: 33.6417, lon: -84.4217, heightM: 121, floorFtMsl: 1403, headingTrue: 227 } };
  let e = towerEye("KATL", data, [], {});
  near(e.eyeM, (1403 - 1026) * 0.3048 + 1.7, 1e-9); assert.equal(e.headingTrue, 227);
  e = towerEye("KDCA", { elevFt: 15, arp: { lat: 38.85, lon: -77.04 } }, [], { KDCA: { lat: 38.8546, lon: -77.0437, floorFtMsl: 215, headingTrue: 121 } });
  near(e.eyeM, 200 * 0.3048 + 1.7, 1e-9); assert.equal(e.headingTrue, 121);
  e = towerEye("KXYZ", { elevFt: 500, arp: { lat: 40, lon: -80 } }, [[40.01, -80.01, 150, 650], [45, -80, 300, 900]], {});
  near(e.eyeM, 150 * 0.3048 - 6, 1e-9); assert.equal(e.src, "FAA obstacle file");
  near(e.headingTrue, 142, 1, "no tuned heading: faces the airport centre");
  e = towerEye("KXYZ", { elevFt: 500, arp: { lat: 40, lon: -80 } }, [[45, -80, 300, 900]], {});
  assert.equal(e.eyeM, 30); assert.equal(e.lat, 40);
}

// nearby pilots
{
  const feed = { pilots: [
    { callsign: "A", latitude: 33.7, longitude: -84.4, altitude: 3000 },
    { callsign: "B", latitude: 35, longitude: -84.4, altitude: 3000 },
    { callsign: "C", latitude: 33.64, longitude: -84.43, altitude: 35000 }
  ] };
  assert.deepEqual(nearbyPilots(feed, { lat: 33.6367, lon: -84.4281 }, 1026).map((p) => p.callsign), ["A"]);
  assert.deepEqual(nearbyPilots(null, { lat: 0, lon: 0 }, 0), []);
}


// aircraft models (data/models, built by scripts/blender/build-aircraft-models.py): parts named by material, the five
// light empties, and the size of their class in CLASSES (glTF axes: x = span, y = up, z = length, nose toward -z)
{
  const { readFileSync, existsSync } = await import("node:fs");
  const glbJson = (file) => {
    const buf = readFileSync(file);
    assert.equal(buf.readUInt32LE(0), 0x46546c67, "glTF binary magic");
    const len = buf.readUInt32LE(12);
    return JSON.parse(buf.subarray(20, 20 + len).toString("utf8"));
  };
  const sample = { heavy: "B77W", quad: "B744", narrow: "A320", regional: "E175", rearjet: "CRJ9", turboprop: "AT76", bizjet: "C56X", ga: "C172", heli: "EC35" };
  const ROLES = new Set(["body", "tail", "engine", "gear", "window", "rotor"]);
  for (const [cls, type] of Object.entries(sample)) {
    const k = aircraftClass(type, "N1");
    assert.equal(k.cls, cls);
    const file = new URL("../data/models/aircraft-" + cls + ".glb", import.meta.url);
    assert.ok(existsSync(file), cls + " model missing (run scripts/blender/build-aircraft-models.py)");
    const j = glbJson(file);
    for (const m of j.materials) assert.ok(ROLES.has(m.name), cls + ": unknown material " + m.name);
    assert.ok(j.materials.some((m) => m.name === "body"), cls + ": no body");
    assert.ok(j.materials.some((m) => m.name === "tail"), cls + ": no tail (the airline colour)");
    const names = new Set(j.nodes.map((n) => n.name));
    for (const l of ["light_left", "light_right", "light_tail", "light_beacon", "light_landing"]) assert.ok(names.has(l), cls + ": no " + l);
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const mesh of j.meshes) for (const prim of mesh.primitives) {
      const a = j.accessors[prim.attributes.POSITION];
      for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], a.min[i]); hi[i] = Math.max(hi[i], a.max[i]); }
    }
    const len = hi[2] - lo[2], span = hi[0] - lo[0];
    if (cls !== "heli") {
      assert.ok(Math.abs(len - k.len) / k.len < 0.08, cls + ": length " + len.toFixed(1) + " vs " + k.len);
      assert.ok(Math.abs(span - k.span) / k.span < 0.08, cls + ": span " + span.toFixed(1) + " vs " + k.span);
    } else assert.ok(Math.abs(span - k.span) / k.span < 0.08, "heli: rotor " + span.toFixed(1) + " vs " + k.span);
    assert.ok(Math.abs(lo[1]) < 0.05, cls + ": wheels on the ground (min y " + lo[1].toFixed(2) + ")");
    assert.ok(Math.abs(hi[2] + lo[2]) < k.len * 0.2 && lo[2] < -k.len * 0.3, cls + ": nose toward -z");
  }
}

// typeModelCode / nearDetail
{
  const idx = { types: ["B738", "A320"], alias: { B736: "B738", A318: "A320", XXXX: "NONE" } };
  assert.equal(typeModelCode("B738", idx), "B738");
  assert.equal(typeModelCode("H/B738/L", idx), "B738");
  assert.equal(typeModelCode("b736", idx), "B738");
  assert.equal(typeModelCode("XXXX", idx), null, "alias to a type with no file");
  assert.equal(typeModelCode("C172", idx), null);
  assert.equal(typeModelCode("B738", null), null);
  assert.equal(nearDetail(500, 60, 40), true, "40 m long at 500 m: big enough");
  assert.equal(nearDetail(5000, 60, 40), false, "at 5 km: the class model");
  assert.equal(nearDetail(5000, 6, 40), true, "binoculars bring it in");
}

// detailed models by type (data/models/types, scripts/blender/build-type-models.py from scripts/blender/aircraft-types.json):
// every type in the spec has a file, Draco compressed, parts named by material, the five lights, and the spec's length,
// span and height; the index lists them and its aliases point at types that exist
{
  const { readFileSync, existsSync } = await import("node:fs");
  const specs = JSON.parse(readFileSync(new URL("../scripts/blender/aircraft-types.json", import.meta.url), "utf8"));
  const index = JSON.parse(readFileSync(new URL("../data/models/types/index.json", import.meta.url), "utf8"));
  assert.deepEqual(index.types, Object.keys(specs.types).sort(), "index.json lists the spec's types (run build-type-models.py)");
  for (const [a, t] of Object.entries(index.alias)) assert.ok(index.types.includes(t), "alias " + a + " -> " + t + " has no model");
  const ROLES = new Set(["body", "tail", "engine", "metal", "dark", "window", "seam", "gear", "prop"]);
  for (const code of index.types) {
    const T = specs.types[code];
    const file = new URL("../data/models/types/" + code + ".glb", import.meta.url);
    assert.ok(existsSync(file), code + " model missing (run scripts/blender/build-type-models.py)");
    const buf = readFileSync(file);
    assert.equal(buf.readUInt32LE(0), 0x46546c67, code + ": glTF binary");
    const j = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8"));
    assert.ok((j.extensionsUsed || []).includes("KHR_draco_mesh_compression"), code + ": Draco compressed");
    for (const m of j.materials) assert.ok(ROLES.has(m.name), code + ": unknown material " + m.name);
    for (const need of ["body", "tail", "window"]) assert.ok(j.materials.some((m) => m.name === need), code + ": no " + need);
    const names = new Set(j.nodes.map((n) => n.name));
    for (const l of ["light_left", "light_right", "light_tail", "light_beacon", "light_landing"]) assert.ok(names.has(l), code + ": no " + l);
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const mesh of j.meshes) for (const prim of mesh.primitives) {
      const a = j.accessors[prim.attributes.POSITION];
      for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], a.min[i]); hi[i] = Math.max(hi[i], a.max[i]); }
    }
    const len = hi[2] - lo[2], span = hi[0] - lo[0], height = hi[1] - lo[1];
    assert.ok(Math.abs(len - T.len) / T.len < 0.03, code + ": length " + len.toFixed(2) + " vs " + T.len);
    assert.ok(Math.abs(span - T.span) / T.span < 0.04, code + ": span " + span.toFixed(2) + " vs " + T.span);
    assert.ok(Math.abs(height - T.height) / T.height < 0.06, code + ": height " + height.toFixed(2) + " vs " + T.height);
    assert.ok(Math.abs(lo[1]) < 0.05, code + ": wheels on the ground");
    assert.ok(lo[2] < -T.len * 0.45 && hi[2] > T.len * 0.45, code + ": nose toward -z");
  }
}


// airline logo index: up to date with sources.json and the PNG files, every logo file present
{
  const { buildIndex } = await import("./build-logo-index.mjs");
  const fs = await import("node:fs");
  const onDisk = JSON.parse(fs.readFileSync(new URL("../data/logos/index.json", import.meta.url), "utf8"));
  assert.deepEqual(onDisk, buildIndex(), "data/logos/index.json is out of date: run node scripts/build-logo-index.mjs");
  for (const [code, a] of Object.entries(onDisk.airlines)) {
    assert.match(code, /^[A-Z]{3}$/);
    assert.match(a.tail, /^#[0-9a-f]{6}$/i, code + " tail colour");
    if (a.file) {
      assert.ok(a.w > 16 && a.h > 16 && a.w <= 256 && a.h <= 256, code + " logo size " + a.w + "x" + a.h);
      assert.match(a.source || "", /^https:\/\/(commons\.wikimedia\.org|en\.wikipedia\.org)\/wiki\/File:/, code + " logo source");
    }
  }
  console.log("logos: " + Object.values(onDisk.airlines).filter((a) => a.file).length + " airlines with a tail logo");
}
console.log("test-cab-view: all passed");
