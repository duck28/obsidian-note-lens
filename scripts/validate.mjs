import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const json = file => JSON.parse(read(file));
const manifest = json("manifest.json");
const pkg = json("package.json");
const lock = json("package-lock.json");
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const {version, minAppVersion, description} = manifest;
assert.equal(manifest.id, "note-lens");
assert.equal(manifest.name, "Note Lens");
assert.equal(manifest.author, "Roland Matuz");
assert.equal(manifest.authorUrl, "https://github.com/duck28");
assert.equal(manifest.isDesktopOnly, true);
assert.match(version, semver);
assert.match(minAppVersion, semver);
assert.equal(json("versions.json")[version], minAppVersion);
assert.ok(description.length <= 250 && /^[A-Z].+\.$/.test(description));
assert.equal(pkg.description, description);
assert.equal(pkg.name, manifest.id);
assert.equal(pkg.license, "MIT");
for (const metadata of [pkg, lock, lock.packages[""]]) assert.equal(metadata.version, version);
if (process.argv.length > 2) assert.equal(process.argv[2], version, "Tag must match manifest");
assert.ok(read("CHANGELOG.md").startsWith("# Release history\n\n## " + version + "\n"));
assert.ok(read("README.md").includes("https://github.com/duck28/obsidian-note-lens/releases/tag/" + version + ")"));
assert.doesNotMatch(read("styles.css"), /!\s*important\b/i, "Prefer scoped selectors in plugin CSS");
assert.match(read("LICENSE"), /^MIT License/);
for (const file of ["main.js", "styles.css", "CONTRIBUTING.md", "SECURITY.md"]) {
  assert.ok(read(file).trim(), "Empty file " + file);
}
assert.ok(!read("main.js").includes('require("./'), "Local module missing from bundle");
console.log("Validated Note Lens " + version + " for Obsidian " + minAppVersion + "+");
