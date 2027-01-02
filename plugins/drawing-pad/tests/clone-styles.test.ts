import assert from "node:assert/strict";
import { it } from "node:test";
import { cloneStyleProperties } from "../src/clone-styles.ts";

it("copies baseline-source after vertical-align, keeping every other property in order", () => {
  const computed = ["align-items", "baseline-source", "display", "overflow-x", "vertical-align", "width"];
  const ordered = cloneStyleProperties(computed);
  assert.deepEqual(ordered, ["align-items", "display", "overflow-x", "vertical-align", "width", "baseline-source"]);
  assert.ok(ordered.indexOf("baseline-source") > ordered.indexOf("vertical-align"));
});
it("leaves a browser without baseline-source unchanged", () => {
  assert.deepEqual(cloneStyleProperties(["display", "vertical-align"]), ["display", "vertical-align"]);
});
