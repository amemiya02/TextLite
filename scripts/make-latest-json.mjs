// Writes latest.json, the manifest the built-in updater reads from the latest
// GitHub release. Run it after "npm run app:release":
//
//   node scripts/make-latest-json.mjs [notes]
//
// Upload the result to the release together with the installers and .sig files.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const bundle = path.join(root, "src-tauri", "target", "release", "bundle");
const base = "https://github.com/amemiya02/TextLite/releases/download/v" + version + "/";

function entry(dir, file) {
  const sig = path.join(bundle, dir, file + ".sig");
  if (!fs.existsSync(sig)) {
    throw new Error("missing " + sig + " (build with npm run app:release and the signing key)");
  }
  return { signature: fs.readFileSync(sig, "utf8").trim(), url: base + file };
}

const nsis = entry("nsis", "TextLite_" + version + "_x64-setup.exe");
const msi = entry("msi", "TextLite_" + version + "_x64_en-US.msi");

const manifest = {
  version,
  notes: process.argv[2] ?? "See the release notes on GitHub.",
  pub_date: new Date().toISOString(),
  platforms: {
    // The updater asks for "<os>-<arch>-<installer>" first, so each kind of
    // install is updated by its own kind of package.
    "windows-x86_64-nsis": nsis,
    "windows-x86_64-msi": msi,
    "windows-x86_64": nsis,
  },
};

const out = path.join(bundle, "latest.json");
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
console.log("wrote " + out + " for version " + version);
