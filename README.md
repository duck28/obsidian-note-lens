# Note Lens

Search across Obsidian notes and attachments by meaning. Ask a question in a pinned sidebar, inspect the passages behind the answer, and open a cited PDF at the right page. You can also work with a selection, summarize a meeting or turn decisions into a checklist.

**Desktop only** · [Roland Matuz (duck28)](https://github.com/duck28) · [MIT license](LICENSE) · [Changes](CHANGELOG.md)

## Before enabling

**Background indexing and attachment indexing start automatically.** Note Lens sends text and vault-relative file paths to the Ollama server on this computer. It stores a local search index outside the vault. If you need to exclude private material before the first scan, stop Ollama before enabling Note Lens. Set exclusions in **Settings → Note Lens**, then start Ollama. See [Privacy and limits](#privacy-and-limits) for details.

### Local models

Use [Ollama](https://ollama.com/download) for vault search. Install an embedding model and a separate chat model. The following commands download example models from the Ollama registry. Review each model’s license and hardware requirements before downloading.

```sh
ollama pull bge-m3
ollama pull llama3.2:3b
ollama list
```

The default embedding model is [BGE-M3](https://ollama.com/library/bge-m3). **Nomic Embed Text** is also supported. Choose the installed chat model in the sidebar. [llama.cpp](#use-llamacpp) can answer instead of Ollama. Using llama.cpp alone works in Selected notes mode. For that setup, turn off background indexing.

## Install or update

1. Download `main.js`, `manifest.json` and `styles.css` from the [GitHub release](https://github.com/duck28/obsidian-note-lens/releases/tag/1.3.3). Create a folder named `note-lens` inside your vault’s `.obsidian/plugins/` directory and put all three files there. GitHub’s automatic source archives require a build before installation.
2. Confirm that `main.js`, `manifest.json` and `styles.css` sit directly inside `.obsidian/plugins/note-lens/`. On macOS, **Command + Shift + .** shows hidden folders in Finder.
3. Restart Obsidian, open **Settings → Community plugins** and enable **Note Lens**. Open **Note Lens: Open sidebar** from the command palette.

To update, save any answers you want to keep, disable the plugin, replace only the three plugin files, and re-enable it. Keep `data.json` to preserve preferences. Obsidian manages the local index separately.

## Background indexing and the sidebar

**Background indexing is on by default.** A few seconds after Obsidian loads the vault, Note Lens checks all supported files against the saved index. It sends new and changed passages to Ollama on this device, including supported attachment text. It also responds to file creation, edits, renames and deletions. The index updates while the vault is open, even with the sidebar closed. If Ollama is unavailable, Note Lens retries after a minute. No chat answer is generated automatically.

Click the **book with a check mark** on the ribbon or run **Note Lens: Open sidebar**. The new tab opens pinned in the right sidebar. The **Pin** and **Unpin** button uses Obsidian’s native tab pinning. **Note Lens: Pin to sidebar** reuses the existing tab. You can drag the tab to the opposite sidebar. Obsidian restores its position and pin state with the workspace. The conversation stays available when switching notes and resets when the panel closes or the app restarts.

The sidebar and status bar show indexing progress. Click the status bar entry to reveal the panel. **Settings → Note Lens → Background indexing** turns automatic updates on or off. With it off, vault searches still refresh the index on demand. **Clear index** disables automatic updates and removes the saved index. Re-enable background indexing when ready.

## Ask your vault

1. Open Ollama. **BGE-M3** is the default embedding model. If you installed **Nomic Embed Text**, choose it in **Settings → Note Lens**. Keep Ollama running for vault search even when llama.cpp generates the answer.
2. Use **Settings → Note Lens → Exclude from vault search** for private folders, templates or saved AI answers you want to leave out. Enter one vault-relative path per line, such as `Private` or `Projects/Draft.md`. Folder rules include descendants. Matching ignores case. Wildcards and Obsidian’s separate search filters do not apply.
3. Press **Ctrl + P** (macOS **Command + P**) and choose **Note Lens: Ask entire vault**. No open note or text selection is required. The sidebar also opens in **Entire vault** mode.
4. Type a question such as *Which deadlines did we agree on for the office move?* Choose **Search** for ranked passages alone, or **Ask** for a cited answer. **Enter** runs Ask. **Update index** builds or refreshes the index without asking a question.
5. Expand **matching passages** below your question. Each number refers to a passage in that answer. Click its path to preview the extracted text. **Open source** opens supported originals in a new tab and closes the pop-up dialog. The sidebar keeps the chat open. PDF citations jump to the page. **Show in folder** locates Office documents and other files outside the built-in viewer. Copy or save an answer first if you want to keep it.

### Attachment indexing

**Index attachments** is on by default, including after upgrading. Review **Settings → Note Lens → Exclude from vault search**. The plugin includes supported files throughout the vault even if no note links to them. To keep a Markdown-only index, switch off **Index attachments** and run **Update index**. The Selected notes picker still only lists Markdown.

| File | Searchable material | Citation |
| --- | --- | --- |
| PDF | Embedded text, split by page | PDF page |
| DOCX | Main document paragraphs and table cell text | Extracted paragraph |
| PPTX | Slide text in presentation order | Slide number |
| XLSX | Saved cell values and coordinates on visible worksheets, excluding hidden rows | Sheet number in workbook order |
| TXT, CSV, TSV | UTF-8 text | Line |
| Canvas | Text cards in file order | Extracted line |
| PNG, JPEG, HEIC, WebP | Recognized text with optional macOS OCR | Image marked OCR |

**Scanned PDFs and screenshots** — On macOS, enable **Recognize text with macOS Vision** and run **Update index**. OCR is off by default. When enabled, a fixed local script runs through macOS’s built-in osascript tool and passes image bytes to Apple Vision. It reads standalone images and PDF pages that have no extractable text. Pages with some text can still contain unrecognized images. Only extracted text goes to the model. Check OCR results against the original, especially amounts and dates. OCR may run again to retrieve a matching passage.

**If something is missing** — Expand the skipped or partially indexed files list in the vault window. **Update index** retries flagged files. Password-protected documents, corrupt files and oversized attachments can be skipped. Unsupported extensions are ignored. Audio, video, legacy DOC/XLS/PPT files, chart interpretation, speaker notes, and images inside Office documents are outside this version’s coverage. Spreadsheet formulas are not recalculated, and saved dates and amounts may appear as raw numbers. Results use passage retrieval, so use a spreadsheet for exact totals across many rows.

**Limits** — Attachments are limited to 64 MiB and four million extracted characters. PDF files can have up to 1,500 pages. Plain text and Canvas inputs have a 16 MiB byte limit. Office packages have additional limits, including 16 MiB per extracted XML part, 32 MiB total extracted XML and 1,000 sheets or slides.

### How the index works

- The startup scan reads included notes with frontmatter and supported attachments and sends overlapping passages with their file names or paths to local Ollama. The first build can take time. **Stop** cancels a foreground request. To stop background work, turn off background indexing. Completed batches are reused when you resume.
- Each subsequent vault search checks file metadata and edits, updates changed or new files, and removes missing and excluded paths. A model change triggers a fresh build. If an external tool preserves timestamps and sizes, clear the index and rebuild to force a refresh.
- The plugin keeps vectors, paths, modification information, passage offsets and model identifiers in Obsidian’s local IndexedDB on this device, separate from the vault. It does not store passage text or chat logs there. Paths and embeddings can reveal sensitive information. Treat the index like private data. **Settings → Note Lens → Clear index** removes the stored records for this vault. Do this before moving the vault or uninstalling. The next vault query rebuilds it.
- Questions are embedded locally and compared by cosine similarity with all indexed passages. Up to eight high-ranking passages within your text budget go to the chat model. A short follow-up can use your previous question for retrieval. Vault answers use the current matches and the previous question for context. **Clear chat** starts fresh.
- Search ranks the closest passages even when evidence is weak. Check citations and use Obsidian’s exact search for exhaustive counts or audits. Large vaults need more memory because vectors are read into memory for each search.

## Ask about selected notes

Start the local chat server. Open a note in editing mode, highlight a passage and press **Ctrl + P** (macOS **Command + P**). Choose **Note Lens: Ask about notes**. You can also right-click in the editor to ask about a selection.

- Choose the provider and a local chat model. If a server starts after you open the window, click the refresh icon.
- Check the sources. A selection is labeled **Selection**. With no selection the entire active Markdown note is included, including frontmatter. Click a source to preview the exact text. Use **Add note** to include another file, or **×** to remove one.
- Try *Which decisions are still open, and who owns each next step?* Or choose a preset and edit the question. **Enter** or **Ask** starts inference. **Shift + Enter** adds a line. **Stop** cancels.
- Follow up in the same window. **Clear chat** keeps your sources. Changing sources starts a new conversation. Close the window to discard the session.
- Check the numbered citations against the source previews. Models can make mistakes. **Copy** copies a response as text. **Save as new note** writes a fresh Markdown file at the vault root with your question, answer, source paths and model. It leaves the originals alone.

## Use llama.cpp

Install [llama-server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) and obtain a local chat model in GGUF format. Replace the quoted path below, then start the server. Choose **llama.cpp** in Note Lens and refresh the model list. Keep Ollama running for whole-vault queries.

```sh
llama-server -m "/path/to/model.gguf" --host 127.0.0.1 --port 8080 -a my-model -c 8192 -np 1
```

The desktop plugin uses Ollama on port 11434 and llama.cpp on 8080 by default. Change ports in **Settings → Note Lens**. Use a trusted, local, unauthenticated server. Start the model servers separately. The optional macOS OCR helper runs on demand.

## Privacy and limits

Note Lens is free to use. No plugin account, hosted API or telemetry is required. Model downloads are separate from the plugin. Keep the local servers under your control.

- **Local network access.** The plugin uses HTTP on `127.0.0.1` for model discovery, embedding and chat. It sends vault content to the configured local processes as described above. Local services can log or forward data. Review server policies before processing confidential files.
- **Vault enumeration.** To find new files, Note Lens lists paths across the vault, then filters by supported file types and your exclusions before indexing. The note picker lists Markdown files so you can select individual notes.
- **Clipboard.** Choosing **Copy** writes the answer to your clipboard. Note Lens never reads clipboard contents.
- **Access outside the vault.** Obsidian’s IndexedDB stores the device-local index in the application profile. On macOS, enabling OCR starts `/usr/bin/osascript` with a fixed Vision script and streams image bytes through standard input. The plugin invokes the executable directly without a shell. File paths and note text never become commands. The plugin can reveal a selected file in the system file manager. It does not scan other folders or download executables.

- Requests use IPv4 loopback only. No redirects, telemetry, web search or automatic downloads. Opening the dialog queries the model list. In Selected notes mode, asking sends the chosen text, vault-relative source paths, question and up to two recent exchanges (6,000 history characters combined). Index exclusions apply only to vault mode. Switching models keeps this context. Clear the chat before switching if you want a fresh start.
- Note Lens rejects recognizable Ollama cloud tags and remote model metadata. A local server can itself forward or log requests. For an extra safeguard, [disable Ollama cloud features](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features). The plugin leaves server settings alone.
- The plugin saves preferences and the local index. Explicitly saved answers follow the vault’s normal sync and backup settings. The preview displays plain text. Saved Markdown escapes raw HTML opening brackets and embed markers. Review generated content before using it with other plugins.
- Manually selected sources are snapshots. Reopen the window to pick up edits. Linked notes, PDFs and images are not automatically expanded. The default source limit is 12,000 characters. Note Lens blocks larger manual inputs and lets you adjust this limit in settings. The model’s own context limit is measured in tokens. If answers seem incomplete, try fewer or shorter sources or increase server context. Replies are limited to 1,536 generated tokens.
- If no model appears, check the port, start the server and refresh. Embedding-only models such as bge-m3 and nomic-embed-text cannot generate answers. Servers that require API keys are unsupported.

## Development

Use Node.js 24 LTS and npm. From the repository root, run `npm ci --ignore-scripts` and `npm run check` for the production build, Obsidian lint rules, tests and release validation. Run `npm run build` to regenerate `main.js` alone. Tests use synthetic data and temporary loopback servers. The plugin has no npm runtime dependencies. Copy the three runtime files to a test vault for manual checks. To make a local installer ZIP, run `python3 package.py` and extract the `note-lens` folder from the installer under `dist/<version>/`. See [contributing](CONTRIBUTING.md), [security reporting](SECURITY.md) and the [release checklist](RELEASING.md) for packaging and verification.

The [Obsidian sample plugin](https://github.com/obsidianmd/obsidian-sample-plugin#manually-installing-the-plugin), [Ollama embedding API](https://docs.ollama.com/api/embed), [Ollama chat API](https://docs.ollama.com/api/chat) and [llama.cpp server API](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) document the installation layout and server interfaces.
