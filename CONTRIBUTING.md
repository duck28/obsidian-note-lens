# Contributing to Note Lens

Use a disposable vault with synthetic notes. Keep personal files, local settings, model weights, logs and generated bundles out of commits. Read [SECURITY.md](SECURITY.md) before reporting a vulnerability.

For bug reports, include your Obsidian and plugin versions, operating system, selected provider, minimal reproduction steps, expected behavior and actual behavior. Remove file paths, prompts and note contents.

Use Node.js 24 LTS and npm. Install with `npm ci --ignore-scripts` and run `npm run check`. Modify the source in `src/` and add regression coverage under `test/`. Keep inference on loopback and make changes to indexing behavior clear in the README. The generated `main.js` is a release asset.

For UI changes, test both narrow and wide sidebars in light and dark themes. Include the steps you tested in the pull request. See the [release checklist](RELEASING.md) for manual cases.
