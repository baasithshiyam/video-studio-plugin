#!/usr/bin/env node
/**
 * Adds a "Video Studio" icon that opens the panel in Google Chrome (macOS).
 *
 * Usage:
 *   node scripts/install-browser.mjs [--workspace ~/VideoStudioWorkspace] [--dest ~/Desktop] [--icon <file.icns>]
 *
 * The icon runs start.sh, so keep this folder where it is.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = os.homedir();
const BUNDLE_ID = "local.video-studio.launcher";

function option(name, fallback) {
  const i = process.argv.indexOf(name);
  const value = i >= 0 ? process.argv[i + 1] : fallback;
  if (i >= 0 && !value) throw new Error(`${name} needs a value`);
  return value && path.resolve(value.replace(/^~(?=$|\/)/, home));
}

if (process.platform !== "darwin") {
  console.error(`The icon is for macOS. Elsewhere, run ./start.sh`);
  process.exit(1);
}

const workspace = option("--workspace", "~/VideoStudioWorkspace");
const app = path.join(option("--dest", "~/Desktop"), "Video Studio.app");
const icon = option("--icon", undefined);

const plist = path.join(app, "Contents", "Info.plist");
const plutil = (...args) => execFileSync("/usr/bin/plutil", args, { encoding: "utf-8" }).trim();
if (fs.existsSync(app)) {
  let id = "";
  try {
    id = plutil("-extract", "CFBundleIdentifier", "raw", plist);
  } catch {
    // Not a readable app, so not ours.
  }
  if (id !== BUNDLE_ID) {
    console.error(`${app} already exists and was not made by this script, so it was left alone.`);
    process.exit(1);
  }
}

const sh = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const script = `VIDEO_STUDIO_DEFAULT_WORKSPACE=${sh(workspace)} ${sh(path.join(PLUGIN_ROOT, "start.sh"))} 2>&1`;

const asText = (s) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const source = `try
	do shell script ${asText(script)}
on error message
	display dialog message buttons {"OK"} default button 1 with title "Video Studio" with icon caution
end try`;

const build = fs.mkdtempSync(path.join(os.tmpdir(), "video-studio-"));
const built = path.join(build, "Video Studio.app");
execFileSync("/usr/bin/osacompile", ["-o", built, "-e", source]);
const builtPlist = path.join(built, "Contents", "Info.plist");
plutil("-replace", "CFBundleIdentifier", "-string", BUNDLE_ID, builtPlist);
const oldIcon = path.join(app, "Contents", "Resources", "applet.icns");
const iconSource = icon ?? (fs.existsSync(oldIcon) ? oldIcon : undefined);
if (iconSource) {
  fs.copyFileSync(iconSource, path.join(built, "Contents", "Resources", "applet.icns"));
  // A compiled asset catalog would win over the .icns file.
  fs.rmSync(path.join(built, "Contents", "Resources", "Assets.car"), { force: true });
  try {
    plutil("-remove", "CFBundleIconName", builtPlist);
  } catch {
    // Not every macOS version adds this key.
  }
}
execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", built], { stdio: "ignore" });
fs.rmSync(app, { recursive: true, force: true });
fs.cpSync(built, app, { recursive: true, verbatimSymlinks: true });
fs.rmSync(build, { recursive: true, force: true });

console.log(`Added ${app}
Double-click it to open Video Studio in Google Chrome.`);
