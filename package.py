"""Build deterministic local archives. Never upload or publish anything."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

root = Path(__file__).resolve().parent
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
if not re.fullmatch(r"\d+\.\d+\.\d+", version) or manifest["id"] != "note-lens":
    raise SystemExit("Invalid version or plugin ID")
if not manifest["isDesktopOnly"] or len(manifest["description"]) > 250:
    raise SystemExit("Review plugin metadata")
subprocess.run(["node", "scripts/build.js"], cwd=root, check=True)
subprocess.run(["node", "--check", "main.js"], cwd=root, check=True)
subprocess.run(["node", "scripts/validate.mjs", version], cwd=root, check=True)
out = root / "dist" / version
out.mkdir(parents=True, exist_ok=True)
runtime = ["main.js", "manifest.json", "styles.css"]
source = runtime + [
    ".gitignore", "LICENSE", "README.md", "CHANGELOG.md", "RELEASING.md",
    "versions.json", "scripts/build.js", "scripts/validate.mjs", "package.py",
    "package.json", "package-lock.json", "eslint.config.mjs",
    "SECURITY.md", "CONTRIBUTING.md", ".github/workflows/release.yml",
    "src/attachments.js", "src/background.js", "src/local.js",
    "src/plugin.js", "src/search.js",
    "test/attachments.test.js", "test/background.test.js",
    "test/local.test.js", "test/search.test.js"
]
for name in runtime:
    shutil.copyfile(root / name, out / name)

def archive(suffix, names):
    name = f"Note-Lens-{version}{suffix}.zip"
    with zipfile.ZipFile(out / name, "w") as z:
        for path in sorted(names):
            entry = zipfile.ZipInfo("note-lens/" + path)
            entry.external_attr = 0o100644 << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(entry, (root / path).read_bytes())
    return name

assets = runtime + [archive("", runtime + ["LICENSE"]), archive("-source", source)]
checksums = "".join(hashlib.sha256((out / name).read_bytes()).hexdigest() + "  " + name + "\n"
                    for name in sorted(assets))
(out / "SHA256SUMS.txt").write_bytes(checksums.encode("utf-8"))
print(out)
