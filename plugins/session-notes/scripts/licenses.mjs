import fs from "node:fs";
import path from "node:path";

/** The full license of each bundled runtime dependency, no SDK or npm required at enable.
 * `root` is the esbuild working directory that the metafile paths are relative to. */
export function thirdPartyLicenses(root, metafile) {
  const notices = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (!match) continue;
    const folder = path.resolve(root, match[1]);
    if (notices.has(folder)) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
    const licenseFiles = fs.readdirSync(folder).filter(file => /^(licen[sc]e|copying)(\.|$)/i.test(file));
    notices.set(folder, `${pkg.name}@${pkg.version} (${pkg.license})\n${licenseFiles.map(file => fs.readFileSync(path.join(folder, file), "utf8")).join("\n")}`);
  }
  return [...notices.values()].join("\n\n----------------------------------------\n\n") + "\n";
}
