import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_SETTINGS, applyChange, parseSettings, regionOf, regionsError } from "../../../src/repository/sessions/settings.ts";

it("automatic pronunciations are off in old and invalid settings, and save only booleans", () => {
  assert.equal(DEFAULT_SETTINGS.autoPronunciations, undefined);
  assert.equal(parseSettings({ languages: ["es"] }).autoPronunciations, undefined);
  for (const invalid of [null, "true", 1, []]) {
    assert.deepEqual(parseSettings({ languages: ["es"], autoPronunciations: invalid }), parseSettings({ languages: ["es"] }));
    assert.throws(() => applyChange(DEFAULT_SETTINGS, { autoPronunciations: invalid }), /Use true or false/);
  }
  const on = applyChange(DEFAULT_SETTINGS, { autoPronunciations: true });
  assert.equal(parseSettings(on).autoPronunciations, true);
  assert.equal(parseSettings(applyChange(on, { autoPronunciations: false })).autoPronunciations, false);
});

// An optional region per language, from its profile's list.
const s = DEFAULT_SETTINGS;

it("a region from the profile's list saves; another region, a language with none and a list of two are refused", () => {
  assert.deepEqual(applyChange(s, { regions: { pt: "BR" } }).regions, { pt: "BR" });
  assert.deepEqual(applyChange(s, { regions: { pt: "PT", es: "MX", zh: "TW" } }).regions, { pt: "PT", es: "MX", zh: "TW" });
  assert.deepEqual(applyChange(applyChange(s, { regions: { pt: "BR" } }), { regions: {} }).regions, {}, "no region again");
  assert.throws(() => applyChange(s, { regions: { pt: "XX" } }), { message: "regions: pt: Use a region from this list: BR, PT." });
  assert.throws(() => applyChange(s, { regions: { nl: "BE" } }), { message: "regions: nl has no regions to pick." });
  assert.throws(() => applyChange(s, { regions: { de: "AT" } }), { message: "regions: de has no regions to pick." });
  assert.throws(() => applyChange(s, { regions: { pt: ["BR", "PT"] } }), { message: "regions: Pick one region per language." });
  assert.equal(regionsError({ pt: "BR" }), undefined);
  assert.ok(regionsError(["BR"]));
  assert.ok(regionsError("BR"));
  assert.ok(regionsError({ "pt-BR": "BR" }), "a key is a base code");
  assert.deepEqual(s.regions, undefined, "the defaults are not changed and carry no regions");
});

it("old settings without regions read as no region; a stored region keeps, a bad one is dropped alone", () => {
  const old = parseSettings({ ...DEFAULT_SETTINGS, languages: ["pt"] });
  assert.equal(old.regions, undefined);
  assert.equal(regionOf(old, "pt"), undefined);
  assert.deepEqual(parseSettings({ languages: ["pt", "es"], regions: { pt: "BR", es: "XX", nl: "BE" } }).regions, { pt: "BR" });
  assert.equal(regionOf(parseSettings({ regions: { pt: "BR" } }), "pt"), "BR");
  assert.equal(parseSettings({ regions: "BR" }).regions, undefined);
  assert.deepEqual(applyChange(parseSettings({ languages: ["pt"] }), { threshold: 7 }).regions, undefined, "another change leaves no regions field");
});
