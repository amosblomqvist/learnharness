// electron-builder config for LOCAL, UNSIGNED macOS packages
// (`npm run desktop:dist:local`). Reads the release config
// (electron-builder.yml) and overrides only what a machine without the
// maintainer's Apple credentials or full Xcode can't do:
//
//   - icon: the pre-flattened build/icon.icns instead of the Icon Composer
//     document build/icon.icon (that one needs Xcode 26+ actool; Command
//     Line Tools are enough here);
//   - signing: ad-hoc ("-") instead of the Developer ID certificate, and no
//     notarization. Apple Silicon refuses to run unsigned arm64 code, so
//     ad-hoc is the minimum. Hardened runtime is off: with an ad-hoc
//     signature it would enforce library validation against the bundled
//     native server modules;
//   - targets: DMG only (the ZIP exists solely as the Squirrel.Mac update
//     payload);
//   - publish: none, so no app-update.yml is baked in and the packaged app
//     never pulls the upstream GitHub release over a local build. The
//     update check just logs an error; the app keeps working.
//
// Everything else (files, extraResources, afterPack, DMG layout) is the
// release config unchanged.
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");

const base = yaml.load(fs.readFileSync(path.join(__dirname, "electron-builder.yml"), "utf8"));

module.exports = {
	...base,
	mac: {
		...base.mac,
		icon: "build/icon.icns",
		identity: "-",
		hardenedRuntime: false,
		notarize: false,
		target: [{ target: "dmg", arch: ["arm64"] }],
	},
	publish: null,
};
