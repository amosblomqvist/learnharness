import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");

try {
  if (fs.lstatSync(output).isSymbolicLink()) {
    throw new Error("Refusing to build into a symlinked dist directory.");
  }
  try {
    fs.lstatSync(path.join(output, "data"));
    throw new Error("Refusing to build over misplaced dist/data; preserve plugin data outside dist first.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(path.join(output, "assets"), { recursive: true });
fs.mkdirSync(path.join(output, "licenses"), { recursive: true });

const common = {
  absWorkingDir: root,
  bundle: true,
  target: "es2022",
  minify: true,
  legalComments: "eof",
  metafile: true,
};

const frontend = await build({
  ...common,
  entryPoints: ["src/main.ts"],
  outfile: path.join(output, "main.js"),
  format: "esm",
  platform: "browser",
  jsx: "automatic",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

const backend = await build({
  ...common,
  entryPoints: ["src/backend.ts"],
  outfile: path.join(output, "backend.cjs"),
  format: "cjs",
  platform: "node",
});

for (const result of [frontend, backend]) {
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.startsWith("src/") && !input.startsWith("node_modules/")) {
      throw new Error(`Unexpected runtime input outside plugin directory: ${input}`);
    }
  }
}

// Copy PDF.js legacy web worker (matching Lector's pdfjs-dist/legacy/build/pdf.mjs import)
// into assets/ with .js extension so the plugin host serves text/javascript.
const workerCandidates = [
  path.join(root, "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
  path.join(root, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"),
];
const workerSrc = workerCandidates.find((candidate) => fs.existsSync(candidate));
if (!workerSrc) throw new Error("Missing pdfjs-dist pdf.worker.min.mjs in plugin node_modules.");
fs.copyFileSync(workerSrc, path.join(output, "assets/pdf.worker.min.js"));

// Concatenate PDF.js text layer CSS + plugin styles into dist/styles.css
const pdfViewerCssPath = path.join(root, "node_modules/pdfjs-dist/web/pdf_viewer.css");
const pdfViewerCss = fs.existsSync(pdfViewerCssPath) ? fs.readFileSync(pdfViewerCssPath, "utf8") : "";
const pluginCss = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
fs.writeFileSync(path.join(output, "styles.css"), `${pdfViewerCss}\n\n${pluginCss}`);

for (const file of ["manifest.json", "README.md", "LICENSE", "THIRD-PARTY.md"]) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}

// Copy bundled dependency license notices
for (const pkg of ["@anaralabs/lector", "pdfjs-dist", "pdf-lib", "lucide-react", "react", "react-dom"]) {
  const dir = path.join(root, "node_modules", pkg);
  if (!fs.existsSync(dir)) continue;
  const license = fs.readdirSync(dir).find((file) => /^licen[sc]e(?:\.|$)/i.test(file));
  if (license) {
    fs.copyFileSync(path.join(dir, license), path.join(output, "licenses", `${pkg.replaceAll("/", "-")}-LICENSE`));
  }
}

console.log(`Built PDF Viewer plugin directly into ${output}`);
console.log(
  `Browser bundle: ${fs.statSync(path.join(output, "main.js")).size} bytes; ` +
  `Backend bundle: ${fs.statSync(path.join(output, "backend.cjs")).size} bytes; ` +
  `PDF worker: ${fs.statSync(path.join(output, "assets/pdf.worker.min.js")).size} bytes.`
);
