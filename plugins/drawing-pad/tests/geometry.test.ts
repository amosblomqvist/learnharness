import assert from "node:assert/strict";
import { it } from "node:test";
import { ZOOM_STEPS, exportBounds, catchZoom, wheelZoom, zoomStep, exportRaster, inkBounds, questionWrap, referenceBounds, viewOrigin, zoomAt } from "../src/geometry.ts";
import type { Stroke } from "../src/strokes.ts";
const pen = (x: number, y: number, pressure = .5): Stroke => ({ tool: "pen", points: [{ x, y, pressure }] });
it("resize changes translation, never world scale; widening reveals both sides", () => {
  assert.deepEqual(viewOrigin(800, 600, { x: 0, y: 0 }), { x: 400, y: 300 });
  assert.deepEqual(viewOrigin(1200, 600, { x: 0, y: 0 }), { x: 600, y: 300 });
  assert.deepEqual(viewOrigin(1200, 600, { x: -1200, y: 2000 }), { x: -600, y: 2300 });
  assert.deepEqual(referenceBounds(600, 200), { x: -300, y: -200, width: 600, height: 200 });
});
it("reference bottom remains 56px above the viewport edge, independent of height and pan", () => {
  for (const [width, height, referenceHeight] of [[800, 600, 200], [1200, 900, 200], [300, 200, 1000]]) {
    const origin = viewOrigin(width!, height!, { x: 0, y: 0 }, true), reference = referenceBounds(670, referenceHeight!);
    assert.equal(origin.x, width! / 2); assert.equal(origin.y + reference.y + reference.height, height! - 56);
    const panned = viewOrigin(width!, height!, { x: -400, y: 300 }, true);
    assert.equal(panned.x, origin.x - 400); assert.equal(panned.y, origin.y + 300);
  }
});
it("bottom anchoring changes only the camera, never reference/export world bounds", () => {
  const history = [pen(-100, 300)]; const before = exportBounds(670, 250, history);
  assert.deepEqual(viewOrigin(1000, 700, { x: 90, y: -120 }, true), { x: 590, y: 524 });
  assert.deepEqual(viewOrigin(1400, 900, { x: 90, y: -120 }, true), { x: 790, y: 724 });
  assert.deepEqual(exportBounds(670, 250, history), before);
});
it("a question wraps to a narrow pad and stops at the app's question width", () => {
  assert.equal(questionWrap(320, 16), 296); assert.equal(questionWrap(694, 16), 670); assert.equal(questionWrap(1600, 16), 670);
  assert.equal(questionWrap(1600, 20), 838); assert.equal(questionWrap(0, 16), 160);
});
it("ink bounds include dot pressure and negative/remote coordinates", () => {
  assert.deepEqual(inkBounds([pen(-2000, 3000, 1)]), { x: -2002.25, y: 2997.75, width: 4.5, height: 4.5 });
});
it("bounds include both endpoints and full radius of each variable-pressure segment", () => {
  assert.deepEqual(inkBounds([{ tool: "pen", points: [{ x: -20, y: 10, pressure: 0 }, { x: 200, y: -100, pressure: 1 }] }]),
    { x: -21.5, y: -101.5, width: 223, height: 113 });
});
it("export is the union of complete reference and visible ink plus existing margin", () => {
  assert.deepEqual(exportBounds(600, 200, [pen(1000, -500)]), { x: -324, y: -526, width: 1350, height: 550 });
});
it("blank references export only the minimal ink region, not the origin or viewport", () => {
  assert.deepEqual(exportBounds(0, 0, [pen(-2000, 3000)]), { x: -2026, y: 2974, width: 52, height: 52 });
});
it("export raster preserves ordinary density and uniformly downsamples large crops", () => {
  assert.deepEqual(exportRaster({ x: -500, y: -100, width: 800, height: 500 }, 2, 100), { width: 1600, height: 1000 });
  assert.deepEqual(exportRaster({ x: -20000, y: 9000, width: 10000, height: 5000 }, 2, 100), { width: 2000, height: 1000 });
  assert.deepEqual(exportRaster({ x: 10, y: -50000, width: 2000, height: 10000 }, 1, 100), { width: 400, height: 2000 });
  assert.deepEqual(exportRaster({ x: 0, y: 0, width: 1, height: 1e8 }, 2, 100), { width: 1, height: 2000 });
});
it("image scale applies before the fixed cap rather than shrinking an already capped image", () => {
  assert.deepEqual(exportRaster({ x: 0, y: 0, width: 1000, height: 600 }, 1, 50), { width: 500, height: 300 });
  assert.deepEqual(exportRaster({ x: 0, y: 0, width: 6000, height: 4000 }, 1, 50), { width: 2000, height: 1333 });
  assert.deepEqual(exportRaster({ x: 0, y: 0, width: 6000, height: 4000 }, 1, 25), { width: 1500, height: 1000 });
  assert.deepEqual(exportRaster({ x: 0, y: 0, width: 1000, height: 600 }, 2, 50), { width: 1000, height: 600 });
  for (const scale of [0, -1, 101, Infinity, NaN]) assert.throws(() => exportRaster({ x: 0, y: 0, width: 100, height: 100 }, 1, scale), /kept/);
});
it("impossible export bounds fail closed before bitmap allocation", () => {
  for (const width of [0, -1, Infinity, NaN]) assert.throws(() => exportRaster({ x: 0, y: 0, width, height: 100 }, 1, 100), /kept/);
  assert.throws(() => exportRaster({ x: Infinity, y: 0, width: 100, height: 100 }, 1, 100), /kept/);
});
it("erased distant strokes do not expand the crop and Undo restores their bounds", () => {
  const far = pen(-100000, 4000), near = pen(0, 0), erase: Stroke = { tool: "eraser", points: far.points };
  assert.deepEqual(exportBounds(0, 0, [far, near, erase]), { x: -26, y: -26, width: 52, height: 52 });
  assert.ok(exportBounds(0, 0, [far, near])!.width > 100000);
  assert.equal(exportBounds(600, 200, [far, erase]), undefined);
  assert.equal(inkBounds([]), undefined);
});
it("inkBounds and exportBounds include arrowhead wings beyond the shaft", () => {
  const shaftOnly: Stroke = { tool: "pen", points: [{ x: 0, y: 0, pressure: .5 }, { x: 100, y: 0, pressure: .5 }] };
  const arrow: Stroke = { tool: "arrow", points: [{ x: 0, y: 0, pressure: .5 }, { x: 100, y: 0, pressure: .5 }] };
  const shaftBox = inkBounds([shaftOnly])!;
  const arrowBox = inkBounds([arrow])!;
  assert.ok(arrowBox.y < shaftBox.y - 4 && arrowBox.height > shaftBox.height + 8);
  const exported = exportBounds(0, 0, [arrow])!;
  assert.equal(exported.x, Math.floor(arrowBox.x - 24));
  assert.equal(exported.y, Math.floor(arrowBox.y - 24));
  assert.equal(exported.x + exported.width, Math.ceil(arrowBox.x + arrowBox.width + 24));
  assert.equal(exported.y + exported.height, Math.ceil(arrowBox.y + arrowBox.height + 24));
});
it("zoomStep moves to the neighbouring level from any zoom; zoomAt keeps the cursor's world point fixed and clamps", () => {
  assert.equal(zoomStep(1, -1), 1.1); assert.equal(zoomStep(1, 1), .9);
  assert.equal(zoomStep(1.03, -1), 1.1); assert.equal(zoomStep(1.03, 1), 1);
  assert.equal(zoomStep(2, -1), 2); assert.equal(zoomStep(.5, 1), .5);
  const cursor = { x: 120, y: -80 };
  let camera = { pan: { x: -300, y: 50 }, zoom: 1 };
  const world = { x: (cursor.x - camera.pan.x) / camera.zoom, y: (cursor.y - camera.pan.y) / camera.zoom };
  for (const target of [1.1, 1.37, 1.9, 3]) {
    camera = zoomAt(camera.pan, camera.zoom, target, cursor);
    assert.equal(camera.zoom, Math.min(2, target));
    assert.ok(Math.abs(camera.pan.x + camera.zoom * world.x - cursor.x) < 1e-9 && Math.abs(camera.pan.y + camera.zoom * world.y - cursor.y) < 1e-9);
  }
  camera = zoomAt(camera.pan, camera.zoom, 1, cursor);
  assert.ok(Math.abs(camera.pan.x + 300) < 1e-9 && Math.abs(camera.pan.y - 50) < 1e-9, "back to 100% returns to the exact view");
  assert.equal(zoomAt(camera.pan, camera.zoom, .1, cursor).zoom, ZOOM_STEPS[0]);
});
it("wheelZoom gives a notched wheel one even click on every platform and follows pixel scrolling and pinches", () => {
  const click = Math.log(1.1), wheel = (deltaY: number, wheelDeltaY: number, ctrlKey = false, deltaMode = 0) =>
    wheelZoom({ deltaY, wheelDeltaY, ctrlKey, deltaMode });
  // Notches: Windows/Linux, a slow macOS click, one with the app zoomed, a line-mode (Firefox) wheel.
  for (const [deltaY, legacy, mode] of [[-100, 120, 0], [-4.000244, 120, 0], [-3.2, 96, 0], [-3, 0, 1]] as const) {
    assert.equal(wheel(deltaY, legacy, false, mode), click); assert.equal(wheel(-deltaY, -legacy, false, mode), -click);
  }
  // Pixel scrolling (macOS trackpad, including an exact multiple of 120) is proportional.
  assert.ok(Math.abs(wheel(-40, 120) - .4 * click) < 1e-12); assert.ok(Math.abs(wheel(2, -6) + .02 * click) < 1e-12);
  // A pinch reports 100 × ln(scale), so it follows the fingers.
  assert.equal(wheel(-1.5, 120, true), .015); assert.equal(wheel(3, -120, true), -.03);
  assert.equal(wheel(0, 0), 0);
});
it("catchZoom is continuous, stops on 100% and needs a little more pinch to leave it", () => {
  const click = Math.log(1.1);
  assert.deepEqual(catchZoom(1.2, .03, 0), { zoom: 1.2 * Math.exp(.03), held: 0 });
  assert.equal(catchZoom(1.03, -.1, 0).zoom, 1, "passing 100% stops on it");
  assert.equal(catchZoom(.95, .04, 0).zoom, 1, "so does arriving just short of it");
  assert.equal(catchZoom(1.1, -click, 0).zoom, 1);
  let at = catchZoom(1.03, -.04, 0), steps = 0;
  while (at.zoom === 1) { at = catchZoom(at.zoom, -.01, at.held); steps++; }
  assert.ok(steps > 1 && steps < 8 && at.zoom < 1, `left after ${steps} small inputs`);
  assert.equal(catchZoom(1, click, .05).zoom, 1.1, "a wheel click leaves at once");
  assert.equal(catchZoom(1.9, 1, 0).zoom, 2); assert.equal(catchZoom(.55, -1, 0).zoom, .5);
});
