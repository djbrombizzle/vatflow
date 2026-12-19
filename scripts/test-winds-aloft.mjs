// node scripts/test-winds-aloft.mjs — Open-Meteo winds parsing and lookups (no network).
import assert from "node:assert/strict";
import { windGrid, openMeteoWindsUrl, parseOpenMeteoWinds, seedWindStations, pointWind, pointHeadwind, WIND_LEVELS, windAtAltitude, forecastTime } from "../shared/winds-aloft.js";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

t("grid covers the lower 48 within lookup range", () => {
  const g = windGrid();
  assert.ok(g.length > 100 && g.length < 200);
  for (const [lat, lon] of [[28.43, -81.31], [47.45, -122.31], [25.8, -80.29], [44.88, -68.83]])
    assert.ok(g.some(([a, o]) => Math.abs(a - lat) <= 2 && Math.abs(o - lon) <= 3), `${lat},${lon}`);
});

t("url asks every level in knots for the current hour", () => {
  const u = openMeteoWindsUrl([[28, -80], [31, -84]]);
  assert.match(u, /latitude=28,31&longitude=-80,-84/);
  for (const [p] of WIND_LEVELS) assert.ok(u.includes(`wind_speed_${p}hPa`) && u.includes(`wind_direction_${p}hPa`));
  assert.match(u, /wind_speed_unit=kn/); assert.match(u, /forecast_hours=1/);
});

const loc = (spd250, dir250) => ({ latitude: 0, longitude: 0, hourly: {
  time: ["2026-12-11T18:00"], wind_speed_250hPa: [spd250], wind_direction_250hPa: [dir250],
  wind_speed_850hPa: [3], wind_direction_850hPa: [120], wind_speed_500hPa: [null], wind_direction_500hPa: [null] } });

t("parses a multi-location answer into stations with FB-style levels", () => {
  const st = parseOpenMeteoWinds([loc(98.6, 271.4), loc(40, 360)], [[28, -80], [31, -84]]);
  const ids = Object.keys(st);
  assert.equal(ids.length, 2);
  const a = st[ids[0]];
  assert.deepEqual([a.lat, a.lon], [28, -80]);
  assert.deepEqual(a.levels[34000], { dir: 271, spd: 99 });
  assert.deepEqual(a.levels[5000], { dir: null, spd: 0 });   // under 5 kt = light and variable
  assert.equal(a.levels[18000], undefined);                  // missing level skipped
  assert.equal(st[ids[1]].levels[34000].dir, 0);
});

t("single-location object and junk are handled", () => {
  assert.equal(Object.keys(parseOpenMeteoWinds(loc(50, 90), [[30, -90]])).length, 1);
  assert.deepEqual(parseOpenMeteoWinds({ error: true, reason: "limit" }, [[30, -90]]), {});
  assert.deepEqual(parseOpenMeteoWinds(null, []), {});
});

t("seeded grid drives point winds and headwind", () => {
  seedWindStations(parseOpenMeteoWinds([loc(100, 270)], [[30, -85]]));
  assert.deepEqual(pointWind(31, -84, 35000), { dirDeg: 270, spdKt: 100 });
  assert.equal(Math.round(pointHeadwind(31, -84, 270, 35000)), 100);   // flying west into a west wind
  assert.equal(Math.round(pointHeadwind(31, -84, 90, 35000)), -100);
});

t("wind between two levels, and the forecast hour", () => {
  const L = { 30000: { dir: 270, spd: 80 }, 34000: { dir: 270, spd: 100 }, 5000: { dir: null, spd: 2 } };
  assert.deepEqual(windAtAltitude(L, 32000), { dir: 270, spd: 90 });
  assert.deepEqual(windAtAltitude(L, 45000), { dir: 270, spd: 100 });
  assert.equal(windAtAltitude(L, 3000).dir, null);
  assert.equal(forecastTime([{ hourly: { time: ["2026-12-19T21:00"] } }]), Date.UTC(2026, 11, 19, 21));
  assert.equal(forecastTime({}), null);
});

console.log(`${n} tests passed`);
