import qrcode from "qrcode-generator";

/** Draws `text` as a QR code. Always dark on white with a quiet zone, whatever the app theme: scanners need the contrast. */
export function drawQr(canvas: HTMLCanvasElement, text: string, size = 220): void {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const modules = code.getModuleCount(), quiet = 4, total = modules + quiet * 2;
  const ratio = Math.min(window.devicePixelRatio || 1, 2), cell = Math.max(1, Math.floor(size * ratio / total));
  canvas.width = canvas.height = cell * total;
  canvas.style.width = canvas.style.height = `${canvas.width / ratio}px`;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the QR code.");
  context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000000";
  for (let row = 0; row < modules; row++) for (let column = 0; column < modules; column++)
    if (code.isDark(row, column)) context.fillRect((column + quiet) * cell, (row + quiet) * cell, cell, cell);
}
