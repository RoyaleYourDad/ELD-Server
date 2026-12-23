# Push tool code to the server

This guide shows how to edit an existing tool, change a few lines, replace a whole
file, or add a new tool.

The server stores each tool as one object: metadata plus a map of file path to source
text. Every push sends the whole tool, so the server always has a complete copy.

There are two ways to do it:

- **Code Studio** in the admin console (`/ui/`): edit in the browser.
- **HTTP API**: pull, edit locally, push back with a script or `curl`.

---

## Way 1 - Code Studio (browser)

1. Open `http://<server>:8787/ui/` and sign in.
2. Open **Tools**.
3. Expand a tool and click a file.
4. Edit the file. Changed files get a dot. The save bar shows how many files changed.
5. Press **Ctrl+S** (or click **Save**).
   - The first save asks you to confirm. Tick or untick **Confirm saves** in the
     toolbar to control later saves.
   - The server revision goes up. The status bar shows the new revision.
6. Use the **Diff** button to compare your draft with the saved server copy.
7. Use **Properties** to change the tool name, version, sites, popup, and other
   metadata.
8. To add a file, right-click in the explorer and choose **New file**.
   To upload files from your PC, use **Upload** or drag files onto a folder.
9. The extension gets the new tool on its next sync. In the extension hub, click
   **Refresh tools** to sync now.

Drafts are saved in your browser while you edit. If you leave the page with unsaved
changes, the console asks first. On return, a banner offers to restore the draft or
discard it.

---

## Way 2 - HTTP API

### 1. Get an admin token

```bash
curl -s -X POST http://localhost:8787/api/admin/extension-token \
  -H "content-type: application/json" \
  -d '{"password":"YOUR_ADMIN_PASSWORD"}'
```

Response:

```json
{"ok":true,"token":"..."}
```

Use that token as the `x-admin-token` header on write requests.

### 2. Pull the existing tool

This read endpoint is public:

```bash
curl -s http://localhost:8787/api/tools/copy-info/source > copy-info.json
```

The response has this shape:

```json
{
  "ok": true,
  "revision": 12,
  "updatedAt": "...",
  "tool": {
    "id": "copy-info",
    "name": "Copy Info Button",
    "sites": ["dash.rtelogs.com"],
    "contentScripts": [{"matches": ["..."], "js": ["tools/copy-info/content.js"]}],
    "files": {
      "tools/copy-info/content.js": "...source text...",
      "hub/in-hub-flag.js": "...source text..."
    }
  }
}
```

### 3. Make the edit locally

Replace a few lines:

```bash
node - <<'NODE'
const fs = require('node:fs');
const data = JSON.parse(fs.readFileSync('copy-info.json', 'utf8'));
const tool = data.tool;
const path = 'hub/in-hub-flag.js';

tool.files[path] = tool.files[path].replaceAll('old text', 'new text');
fs.writeFileSync('push.json', JSON.stringify({ files: tool.files }, null, 2));
NODE
```

Replace a whole file:

```bash
node - <<'NODE'
const fs = require('node:fs');
const data = JSON.parse(fs.readFileSync('copy-info.json', 'utf8'));
const tool = data.tool;

tool.files['hub/in-hub-flag.js'] = fs.readFileSync('new-in-hub-flag.js', 'utf8');
fs.writeFileSync('push.json', JSON.stringify({ files: tool.files }, null, 2));
NODE
```

To change metadata too, add fields next to `files`:

```json
{
  "name": "Copy Info Button",
  "version": "1.2.0",
  "sites": ["dash.rtelogs.com"],
  "files": { "...": "..." }
}
```

You can also send metadata only, without `files`. The server keeps the saved
files and changes only the fields you send:

```bash
curl -s -X PUT http://localhost:8787/api/tools/copy-info/source \
  -H "content-type: application/json" \
  -H "x-admin-token: YOUR_TOKEN" \
  -d '{"tagline":"New one-line summary","optIn":true}'
```

### Properties parity with Code Studio

Every field in the **Properties** panel has an HTTP field with the same name:

| Properties field | JSON field | Type / notes |
| --- | --- | --- |
| Tool id | `id` | Cannot change after create. Use it in the URL only. |
| Name | `name` | Text, required. |
| Short name | `shortName` | Text, optional. |
| Version | `version` | Text, for example `1.2.0`. |
| Tagline | `tagline` | Text, one line. |
| Description | `description` | Text, may be long. |
| Sites | `sites` | Array of host names, for example `dash.rtelogs.com`. Do not add a path or wildcard. |
| Icon | `icon` | One of `wrench`, `truck`, `pin`, `fuel`, `compass`, `box`, `check`, `clock`, `map`, `copy`, `shield`, `bolt`. |
| Color | `color` | Hex color, for example `#2f6bff`. |
| Folder | `folder` | Default `tools/<id>`. |
| Maintenance note | `maintenance` | Text or `null`. Shown in the hub. |
| Auto-enable | `auto` | Boolean. Default `true`. |
| Opt-in | `optIn` | Boolean. Default `false`. |
| Hidden | `hidden` | Boolean. Default `false`. |
| Built in | `builtIn` | Boolean. Default `false`. |
| `tool.json` -> `contentScripts` | `contentScripts` | Array of `{ matches, js, css, runAt, world }`. |
| `tool.json` -> `backgroundScripts` | `backgroundScripts` | Array of file paths. |
| `tool.json` -> `popup` | `popup` | Path to the popup HTML file, or `null`. |
| `tool.json` -> `declarativeNetRequestRules` | `declarativeNetRequestRules` | Path to the rules JSON file, or `null`. |
| Files | `files` | Object that maps file path to source text. Replaces the whole map. |

Example: change all properties at once:

```bash
curl -s -X PUT http://localhost:8787/api/tools/copy-info/source \
  -H "content-type: application/json" \
  -H "x-admin-token: YOUR_TOKEN" \
  --data-binary '{
    "name": "Copy Info Button",
    "shortName": "Copy Info",
    "version": "1.3.0",
    "tagline": "Copies driver info to the clipboard",
    "description": "Adds a button to copy the selected driver.",
    "sites": ["dash.rtelogs.com"],
    "icon": "copy",
    "color": "#2f6bff",
    "folder": "tools/copy-info",
    "maintenance": null,
    "auto": true,
    "optIn": false,
    "hidden": false,
    "builtIn": false,
    "contentScripts": [
      { "matches": ["https://dash.rtelogs.com/*"], "js": ["tools/copy-info/content.js"], "css": [] }
    ],
    "backgroundScripts": ["tools/copy-info/background.js"],
    "popup": "tools/copy-info/popup/popup.html",
    "declarativeNetRequestRules": null
  }'
```

Keep only file paths that exist in the tool's `files` map. Replace the paths
above with the real paths of the tool you edit.

The `tool.json` tab in Code Studio edits the four manifest fields above
(`contentScripts`, `backgroundScripts`, `popup`, `declarativeNetRequestRules`).
For terminal edits, send them as top-level JSON fields like in this example.
If `contentScripts` names a file that is not in `files`, the server rejects the
push with `400` and explains which path is missing.

### 4. Push it back

```bash
curl -s -X PUT http://localhost:8787/api/tools/copy-info/source \
  -H "content-type: application/json" \
  -H "x-admin-token: YOUR_TOKEN" \
  --data-binary @push.json
```

Response:

```json
{"ok":true,"tool":{"id":"copy-info","name":"Copy Info Button","files":{}},"revision":13}
```

`POST` works the same as `PUT`.

---

## Add a new tool

Use `POST /api/tools/<id>/source` with metadata and files:

```bash
curl -s -X POST http://localhost:8787/api/tools/my-tool/source \
  -H "content-type: application/json" \
  -H "x-admin-token: YOUR_TOKEN" \
  --data-binary @my-tool.json
```

`my-tool.json` shape:

```json
{
  "name": "My Tool",
  "version": "1.0.0",
  "tagline": "Short description",
  "runtime": "remote",
  "sites": ["example.com"],
  "contentScripts": [
    {"matches": ["https://example.com/*"], "js": ["tools/my-tool/content.js"], "css": ["tools/my-tool/content.css"]}
  ],
  "backgroundScripts": ["tools/my-tool/background.js"],
  "files": {
    "tools/my-tool/content.js": "// content script",
    "tools/my-tool/content.css": "/* styles */",
    "tools/my-tool/background.js": "// background script"
  }
}
```

Rules for the tool id: lowercase letters, numbers, `_` or `-`, max 64 characters.
The route returns `201` when it creates the tool.

Import a full tool JSON (single tool, list, or `{ "tools": [...] }`) with:

```bash
curl -s -X POST http://localhost:8787/api/tools/import \
  -H "content-type: application/json" \
  -H "x-admin-token: YOUR_TOKEN" \
  --data-binary @my-tool.json
```

---

## Important points

- **`files` replaces the whole file map.** Send every file in the tool, not only the
  edited file. If you send only one file, all other files are removed.
- **Missing metadata keeps the saved values.** If the body has only `files`, the
  stored name, sites, scripts and other fields stay as they are.
- **File references must point at files that exist.** If `contentScripts` or
  `backgroundScripts` names a missing file, the server rejects the push with `400`
  and an error message.
- **Last write wins.** Pull again before you push if someone else may have edited
  the tool.
- **Size limit.** `PUT/POST /api/tools/<id>/source` accepts bodies up to 5 MB.
- **Sync to extensions.** After a push, the server revision goes up. Extensions
  download the new tool on the next catalog sync, or when you click **Refresh tools**
  in the hub.
- **Errors are shown as-is.** If the server returns `400`, `404` or `409`, the
  response body has `{"ok":false,"error":"..."}`.

---

## Quick check list

1. Get token.
2. `GET /api/tools/<id>/source` and save the JSON.
3. Change the files in `tool.files`.
4. Build `{ "files": ... }` and keep all files.
5. `PUT /api/tools/<id>/source` with `x-admin-token`.
6. Check the response has `"ok": true` and a higher `revision`.
7. Click **Refresh tools** in the extension hub.
