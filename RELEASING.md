# Release checklist

Use the source tree as the repository root. Publish only reviewed code and documentation. Keep test vaults, model files, user settings, logs, screenshots of personal data and local helper scripts out of the repository.

## Build and verify

1. Match the release version in `manifest.json`, `package.json`, `package-lock.json`, `README.md` and `CHANGELOG.md`. Map the version to its minimum supported Obsidian version in `versions.json`. Use a plain numeric tag matching the manifest, for example `1.3.3`.
2. Use Node.js 24 LTS. Run `npm ci --ignore-scripts`, `npm run check` and `npm audit`. Review the generated file against the source.
3. Run `python3 package.py` using Python 3.9 or later. This stages the runtime assets, manual installer, source archive and checksums under `dist/<version>/`. Each build includes only the listed release files.
4. Extract the manual ZIP in a disposable vault. Confirm the plugin loads, the sidebar opens and pins, and the status bar remains visible. Run the checks below.
5. Check the [developer policies](https://docs.obsidian.md/Developer%20policies) and [submission requirements](https://docs.obsidian.md/community-directory/submission-requirements-for-plugins) for changes. Confirm the plugin ID is still available before initial submission.

## Manual checks

- Resize the sidebar to 210, 240, 260, 300, 352.5 and 385 pixels. Check a long answer, Clear chat, Search, Ask, Stop and the status bar in both light and dark themes. Hide the status bar and check that the freed space returns.
- Verify that startup indexing respects exclusions, stops when disabled and resumes after a local server outage. Edit, rename and delete a test note and check the next search.
- Test a multi-page PDF, a spreadsheet, a scanned page and an unreadable attachment. Open the cited page and confirm the skipped-file report. On macOS, also check optional OCR.
- Check both Ollama and llama.cpp. Verify that an unavailable model leaves a useful message. Confirm that clearing the index stops automatic indexing and preserves sources.

## Publication

Push the reviewed commit to main and confirm the checks pass. Push a tag on that commit matching the exact manifest version without a prefix. The release workflow runs the checks again, verifies the tag, packages and attests the build, then publishes **main.js**, **manifest.json** and **styles.css** as the only three uploaded assets. Include their SHA-256 checksums in the release notes. Keep the optional ZIPs and checksum file local.

Download the release into an empty directory. Compare `shasum -a 256 main.js manifest.json styles.css` with the release notes and run `gh attestation verify main.js --repo duck28/obsidian-note-lens`. Compare all three runtime files with a clean local build from the tag and check that the default branch manifest is publicly readable.

For the first listing, follow [Obsidian’s submission guide](https://docs.obsidian.md/plugins/releasing/submit-plugin) and link the repository in the [Community directory](https://community.obsidian.md/). Address review feedback before announcing availability.
