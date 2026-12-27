# Release history

## 1.3.3

- Keep hidden controls out of the sidebar and dialog with a scoped CSS selector. Chat layout and button behavior stay the same.
- Attach only `main.js`, `manifest.json` and `styles.css` to GitHub releases. SHA-256 checksums appear in the release notes. Run `python3 package.py` from the source tree to build the installer ZIP locally.
- Document vault enumeration, clipboard writes and optional macOS OCR. The JavaScript bundle is unchanged from 1.3.2.

## 1.3.2

- Make Note Lens settings searchable on Obsidian 1.13 and later while retaining the settings tab for older versions.
- Use the active document for OCR and the main window for background timers.
- Check manifest consistency, lint the source and test the production build before publishing release assets.

## 1.3.1

- Keep the sidebar question box above Obsidian’s status bar when the status bar overlaps the panel.
- Align Clear chat, Search and Ask in one row. Compact the labels and icons as space decreases, keeping keyboard and screen reader labels.
- Package the public source, installation instructions, privacy disclosures and MIT license.

## 1.3.0

- Add a pinnable sidebar and automatic background indexing with progress and retry support.

## 1.2.0

- Index PDFs, Office documents, plain text and Canvas cards. Add optional macOS Vision OCR and source locations.

## 1.1.0

- Search the whole vault using local embeddings, incremental indexing and path exclusions.

## 1.0.0

- Ask about selected notes, chat with Ollama or llama.cpp and save cited answers.
