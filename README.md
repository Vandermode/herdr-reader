# Reader for Herdr

A native Markdown and image reader for [Herdr](https://herdr.dev), with Markdown editing and a Files pane for browsing, creating, importing, renaming and deleting files. Renders `.md` and `.markdown` files directly with Herdr's built-in `TextView`, with selectable text, scrolling, theme colors, automatic refresh every three seconds, and local file editing with explicit saves. Images and Mermaid diagrams are rendered by a local Node.js helper.

![Markdown reader preview](preview.png)

Available to the Herdr community through the `herdr-mod` topic. [RECIPE.md](RECIPE.md) describes how to build and install it from an empty folder.

## Right-hand previews on macOS and Windows with WSL

On macOS, use [Vandermode/herdr-setup](https://github.com/Vandermode/herdr-setup) to install the
preview and workspace mods and their matching main-powr layout. The standalone install below
only installs Reader and optionally Files.

Normal clicks stay in Codex. To open a supported terminal file link directly
in Reader, use **Ctrl-click** on Windows or **Command-click** on macOS.
The panel shows PDF pages, Markdown, images, tables and text. To move a file
from the Codex sidebar to Reader, click **Preview** in the pane header.
Only this button triggers the sidebar adapter, which recognizes the English
file-panel prompts in Codex CLI 0.177.1. Other versions may differ.

**Open locally** launches the system viewer. For a remote file this downloads an independent
copy (up to 100 MiB) under ~/Library/Caches/Herdr/Opened Files on macOS or
~/.cache/herdr-reader/opened in WSL.
Edits stay local. Save important changes outside the cache. A remote HTML page opens
on request as a static snapshot. Script execution and network loading are blocked.
The snapshot includes up to 48 references to CSS and raster images from within the
page folder (2 MiB markup, 8 MiB linked assets). Use Download for the original.
Remote PDF previews use python3, pdfinfo and pdftoppm on the server. The continuous
viewer renders visible pages and prefetches one neighbor on each side.
Both backends need Node 22.16+ and hc in ~/.local/bin.

### Code and workspace tools

These features adapt ideas from [Matheus's Viewr branch](https://github.com/matheusvms/herdr-setup/tree/b1c87e862553e65fb7bd36c572a8649a0ba346f1)
to Reader's single preview dock and the existing Herdr Core connection.

- Open a source link such as `train.py:120-135`, `run.sh#L7` or `vscode://file/tmp/run.py:5`.
  Reader uses a read-only editor with line numbers and language-dependent highlighting.
  It checks for changes, joins unique soft wraps, and tries a bounded search below the
  terminal folder for missing relative paths. The preview reads the first 1 MiB.
  Logs ending in .log, .out or .err follow the last 256 KiB until paused.
- Find **Jobs** below Agents. A single configured cluster gets a label such as
  **ORIX Jobs**. Multiple clusters get separate tabs with live counts. Select a
  tab to see its queue, select it again to collapse it, or use **Expand** for
  more space. Herdr remembers your tab and the panel height you set by dragging
  its edge. **Refresh** checks the selected cluster. All clusters refresh every
  minute and on connection changes.
  With the sidebar hidden, open **Search or run** (Ctrl/Cmd-Shift-P) and choose
  **Slurm Jobs**. A shortcut can target a named tab with `workspace-tools.jobs.Compute`.
- Job rows show GPU count and model, CPUs and system RAM reported by Slurm.
  **Req.** marks pending requests. An untyped GPU count means the scheduler
  has supplied no model. Hover for the full GPU name and partition. Select a
  job to follow stdout when the output file is accessible. Completion notices
  use `sacct` and omit log contents. Each cluster keeps its last eight departures
  during the session.
- To monitor clusters through a connected workstation, add one entry per cluster
  to a private `data/workspace-tools/routes.json` in the Herdr app directory.
  Use a unique name for each cluster. For example

  ```json
  [
    {"name":"Compute","on":"lab","host":"user@login.example.org","key":"/home/user/.ssh/cluster"},
    {"name":"Batch","on":"lab","host":"batch.example.org"}
  ]
  ```

  The optional key path belongs to the gateway. To try SSH from the local Core
  first, add `"preferLocalSSH": true` to that route and configure the host in
  that machine's SSH config. Both paths use batch mode and strict host key
  checking. A local connection failure can fall back to the gateway. A host
  key mismatch or an empty queue never triggers a retry.
- Use **Download** in Reader or **Transfers → +** to browse a connected machine.
  Ctrl/Cmd-click on other remote files and folders opens the same dialog. Pick a
  local destination. Core owns each Python 3 worker via `hc run --bg --rm` with
  no parent or workspace labels. It continues after the dialog closes and removes
  the temporary terminal on exit. Pause takes effect between 4 MiB chunks. Resume checks source versions.
  Downloads never replace an existing file. Hidden partial folders stay next to
  the destination. Hiding a row leaves any partial data in place. Symlinks, special
  files, incompatible names and trees over 20,000 entries are refused.
- Select **Dictate → Record** for local Whisper transcription, then **Stop and
  transcribe** and **Copy draft**. Review the draft before pasting it into a terminal.
  Only Record starts capture. A clip lasts up to 60 seconds. Closing the dialog
  stops the heartbeat and capture expires within six seconds. Allow microphone
  access on first use. Edit `~/.local/share/herdr-reader/voice/words.txt` to add
  vocabulary or corrections such as `her door => Herdr`.

Run `bash ~/.config/herdr-app/mods/workspace-tools/setup-voice.sh` once on Mac
with Homebrew. On Windows run the same script from WSL using the mounted path
to your Windows Herdr profile. It targets Ubuntu 24.04 with WSLg, uv, Git,
make and g++. It installs tools and a checksum-verified Whisper large-v3-turbo
model under the current user's home. No audio is sent to the cluster.

For a transport smoke test, run `python3 -I tests/transfer-core.py` with hc on PATH.
It uses two scratch sessions, exercises the same `hc exec` launch as the app,
checks every byte and verifies automatic removal of the worker.

### Remote reuse

Reopening a PDF page checks the readable source's size, device, inode,
modification and change times on the host. An unchanged page skips Poppler
and the image transfer. Standalone and Markdown images use a similar check
on GNU stat hosts. Other hosts can still transfer images normally. **Reload**
requests a fresh preview. Zooming an open page stays local. A failed remote
check never authorizes an offline preview. Text and Markdown source files
continue to use Herdr's normal reads.

Reader keeps hash-verified page images for up to seven days (192 MiB) and
remote image previews for one day (192 MiB). **Open locally** checks the
remote version and can reuse a private original under the sibling
originals directory for seven days (256 MiB). Each launch still gets a
separate editable copy. Cache cleanup never deletes those working copies.

### Equations

With [Herdr Preview](https://github.com/Vandermode/herdr-app), complete display
equations render in place in Codex. Select the rows to copy TeX or use
**∑ Source** and **∑ Render** to switch all Codex panes between the two views.
This choice persists locally. No dock opens and the terminal keeps its width.

On a stock desktop build, click **∑ Preview** in the focused Codex pane header to typeset LaTeX from
selected terminal rows or the current view (up to 128 rows and 32 equations).
Delimiters include \[...\], \(...\), $$...$$ and $...$. Click again after
scrolling. Reader opens the results in the right dock, leaving the terminal
unchanged. Markdown also typesets display equations on their own lines and
math, tex or latex fences. Unsupported Markdown formulas retain their source.

Only extracted formulas enter the local typesetter. The temporary request
is removed after rendering. KaTeX and a headless browser render offline
with bundled fonts. The dock receives references to local images in
data/md-viewer/media, which share the one-day media cleanup policy.

On Windows, select Ubuntu WSL as the local Herdr backend. Install Reader
and its renderer dependencies in the Windows Herdr configuration directory
using WSL Node. Copy both mods/file-preview and mods/preview-pane there
alongside mods/reader. Use the [main-powr layout](https://github.com/Vandermode/herdr-setup/blob/main/profile/main-powr.json)
with its document-preview block, preview-pane header and file-preview link
handler. WSL uses wslpath, Python 3 and Poppler (poppler-utils on Ubuntu)
for local rendering. Opening documents in Windows requires WSL interop.

Run the preview tests with `node --test tests/preview*.test.mjs`.

## Install

With Herdr, Node.js 22+ and npm installed:

```sh
git clone https://github.com/Vandermode/herdr-reader.git
cd herdr-reader
```

```sh
./scripts/install.sh
```

To also connect the Files pane in the active layout:

```sh
./scripts/install.sh --files
```

This clones Herdr's shipped Files mod into `md-files`, installs the companion, and changes the active personal layout's Files reference. A shipped layout is cloned first. The original layout file is backed up under `~/.config/herdr-app/backups/md-viewer/`. Other layouts retain their own Files mod. Requires Python 3 for this optional integration.

The basic install copies this mod into `${HERDR_APP_HOME:-~/.config/herdr-app}/mods/reader` and runs Herdr's checker. Run again after updating the repository.

Existing `md-viewer` panes remain supported after upgrading; new panes use `reader`.

## Open a file beside your terminal

```sh
herdr-app do pane.split '{"direction":"right","mod":"reader","props":{"file":"/absolute/path/README.md"}}'
```

Or open an empty viewer and type a path or drop a Markdown or image file into it:

```sh
herdr-app do pane.split '{"direction":"right","mod":"reader"}'
```

Press Enter or Open to load a path. Relative paths resolve against the terminal folder focused when the viewer starts. Local `~/` paths are supported. Refresh reloads immediately; changes are otherwise picked up within three seconds. Empty documents render as empty documents; unreadable files display an error and are retried automatically. Each pane holds its own document. Files are written only when you press Save.

For a remote file, pass an absolute path and `"on":"machine-name"` in props. Drag-and-drop paths refer to local files, so use that with local viewers.

## Open from Files

In the connected Files pane, click a Markdown or supported image file to open Reader directly inside Files. Click **← Files** to return to the list with expanded folders preserved. No new pane is created. Markdown drafts are kept when returning to the list and recovered when you reopen the file. Other files retain their normal source preview.

Use the **new file** or **new folder** SVG icon in the Files header to create an item. Enter a name or a path relative to the displayed root, such as `docs/notes.md`, then press Enter or Create. Parent folders must exist. Existing items are never overwritten, and errors keep the entered name for correction. New items appear in the list immediately. Creation also works on connected Unix machines.

Drop one or more files from Finder or your file manager anywhere in Files to copy them into the selected folder, including while a preview is open. Expanding a folder selects it as the destination; the drop strip shows its full path. Collapsing it returns the destination to its parent. **Use root** resets the destination to the browser root. Dropping directly onto a folder row copies into that folder, even when it is collapsed, without changing the selected destination. Originals remain in place, existing names are skipped with an error, and successful copies appear immediately. Dropping folders and importing into remote folders are not supported.

To move a file already in Files, drag its row onto a folder and release. The folder is highlighted and the bottom strip shows the target path. Drop on the **Root folder** row below the header, or on the bottom strip, to move it to the browser root. Releasing elsewhere or leaving the pane cancels the move. Existing destination names are never overwritten.

Right-click a local `.html` or `.htm` file and choose **Open in browser** to launch it in your configured default web browser. Remote HTML files do not show this action.

On macOS, right-click a local file or folder and choose **Reveal in Finder** to open its containing folder with the item selected.

Right-click any file or folder and choose **Copy path** to copy its absolute path. For files on an SSH machine, **Download…** lets you choose a local destination folder. Downloads preserve the remote original, refuse existing destination names, and show progress or errors in Files. Transfers use chunks, so the image preview's 5 MiB limit does not apply. Changing the Files location cancels an unfinished download and removes its partial file. Downloading folders is not supported.

Right-click a file or folder and choose **Rename…**, enter its new name, then press Enter or Rename. Existing names are refused. Folder renames preserve expanded descendants and the selected copy destination.

Right-click a file or folder and choose **Delete…**. Confirm **Delete permanently** to remove it; deleting a folder also removes its contents. Cancel leaves it untouched. Failed deletions show an error, and the list refreshes after a successful deletion.

Reader also remains available as a standalone pane using the command above.

## Edit and save

Click **Edit** to edit Markdown source. **Preview** renders the current draft without saving. When changes exist, **Save** writes them to the local file and **Discard** abandons the draft and reloads from disk. Save checks that the file still matches the version originally read; conflicting external changes leave both the disk file and your draft intact. Copy the draft elsewhere before discarding if you need to reconcile a conflict.

Automatic refresh pauses while editing or when unsaved changes exist. Opening another path or refreshing cannot discard a dirty draft. Drafts are stored per file within the pane's local storage, so they can recover after a hot reload or app restart while that pane remains. Removing the pane removes its copy of state; save before closing it. Remote files are read only because Herdr's `writeTextFile` API writes locally only.

## Validate

```sh
herdr-app check mods/reader
herdr-app check ~/.config/herdr-app/mods/md-files
node --test tests/viewer.test.mjs tests/files.test.mjs tests/renderer.test.mjs
```

Herdr must provide the `gpui-kit`, `gpui-base`, and `herdr` runtime modules. This is a native mod, not a browser or Node application. Text and links use Herdr’s native Markdown renderer.

## Images and Mermaid

Open standalone PNG, JPEG, GIF, WebP, SVG, AVIF or TIFF files using the same path field, drag-and-drop, or a click in Files. Images scale to the pane width, preserve their aspect ratio and display their filename. Image files are read only; GIF previews show a still frame. Press Refresh to pick up changes to the image. SSH image previews use the existing Herdr machine connection: open an image from remote Files, or pass its absolute remote path and `"on":"machine-name"` in Reader props.

The installer installs a local rendering helper and Chromium through Mermaid CLI. PNG, JPEG, SVG and other Sharp-supported images are converted to native previews. Relative paths resolve against the Markdown file’s folder; HTTP(S), file URLs, data URLs and reference-style Markdown images are supported. Images appear as separate blocks, including images embedded in a paragraph or list; HTML `<img>` tags are not handled by this helper.

Fenced `mermaid` blocks render locally as images at 2× resolution with transparent backgrounds and the current light/dark appearance. Failed images and diagrams show an error; invalid diagrams retain their source. Ordinary code blocks remain code. Rendered diagrams are images, so their labels are not selectable. Remote Markdown supports images and diagrams too: relative image paths resolve beside the remote document, and absolute paths and file URLs refer to that machine. HTTP(S) images are fetched locally. SSH transfers support Unix hosts with `sh`, `wc`, `head` and `base64`, with a 5 MiB limit per image; Node.js and renderer dependencies are needed only locally. Assets are cached under Herdr’s `data/md-viewer/media`; generated cache files unused for 24 hours are removed automatically after rendering a document. Reusing a diagram renews its retention period. Cleanup runs when a document renders, rather than while the reader is idle. You can also remove that folder to clear the cache. Refreshing a clean document picks up Markdown changes; press Refresh to reload image-only changes.

Open `examples/media-test.md` to check local images, remote images, flowcharts and sequence diagrams. Renderer tests require `npm ci --prefix renderer`, followed by `node --test tests/renderer.test.mjs`.
