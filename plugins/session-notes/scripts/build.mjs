import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
try {
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a linked directory.");
  try { fs.lstatSync(path.join(output, "data")); throw new Error("Refusing to build over plugin data."); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
} catch (error) { if (error.code !== "ENOENT") throw error; }
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
const common = { absWorkingDir: root, bundle: true, target: "es2022", minify: true, legalComments: "eof" };
const frontend = await build({ ...common, entryPoints: ["src/main.ts"], outfile: path.join(output, "main.js"), format: "esm", platform: "browser", metafile: true });
await build({ ...common, entryPoints: ["src/backend.ts"], outfile: path.join(output, "backend.cjs"), format: "cjs", platform: "node" });
for (const file of ["manifest.json", "README.md", "LICENSE", "THIRD-PARTY.md"]) fs.copyFileSync(path.join(root, file), path.join(output, file));
fs.copyFileSync(path.join(root, "src/styles.css"), path.join(output, "styles.css"));

// Include the full license of each bundled runtime dependency, no SDK or npm required at enable.
const notices = new Map();
for (const input of Object.keys(frontend.metafile.inputs)) {
  const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (!match) continue;
  const folder = path.resolve(root, match[1]);
  if (notices.has(folder)) continue;
  const pkg = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  const licenseFiles = fs.readdirSync(folder).filter(file => /^(licen[sc]e|copying)(\.|$)/i.test(file));
  notices.set(folder, `${pkg.name}@${pkg.version} (${pkg.license})\n${licenseFiles.map(file => fs.readFileSync(path.join(folder, file), "utf8")).join("\n")}`);
}
fs.writeFileSync(path.join(output, "THIRD-PARTY-LICENSES.txt"), [...notices.values()].join("\n\n----------------------------------------\n\n") + "\n");
for (const entry of ["main.js", "backend.cjs", "styles.css"]) console.log(`${entry}: ${fs.statSync(path.join(output, entry)).size} bytes`);
