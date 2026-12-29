# How to edit the tools

The tools are the parts of the extension your team sees: the Copy button, the Review
panel, the driver search and the maps. They live on the server. You change them there,
and every PC gets the change by itself. The extension does not need an update.


## Edit and test in your own Chrome

Your Chrome gets your edits. The team keeps the normal tools until you publish.

**To connect your Chrome**

1. In the admin, open **Extension tools** and copy the **test code**.
2. Open the extension, go to **Settings**, paste it into **Access key** and press **Connect**.

The code changes by itself every 7 days, but never in the middle of a test. If the page says
"Not connected yet", copy the new code and paste it again. **Rotate code** changes it right
away. The switch next to the code turns it off, and then nobody can test. A Chrome with an old
or turned off code just gets the normal tools.

**Every time you want to change something**

1. Press **Download all**. Right-click the zip and choose **Extract All**.
2. On the same page press **Choose folder** and pick that folder. Keep the page open.
3. Open a file in a text editor, change it and save it.
   VS Code is a good free editor. Notepad works too. Do not use Word.
4. In the extension press **Sync now**, then reload the log page. You see your change.
5. Not right yet? Change the file again, save, Sync now, reload.
6. Happy with it? Press **Publish to everyone**. Or press **Stop test** to go back.

The page tells you when your Chrome has the newest copy. If there is a typing mistake, it
shows the file and usually the line, and your Chrome keeps the last good copy.

Every other PC gets a published change within about 5 minutes. Pages that are already open
need a reload.

**To see errors from a tool on a page**, press F12 on the log page and open **Console**.

Marks and notes you save while testing are real, so test on a driver where that is fine.


## Without testing, or on another PC

1. Change the files. Then select everything in the folder, right-click, **Send to**,
   **Compressed (zipped) folder**.
2. In the admin press **Upload zip**. You see a list of what changed.
3. Press **Publish to everyone**, or **Test in my Chrome first**.


## If something goes wrong

Open **Extension tools**, click the tool, and press **Restore** on an older version.
You can also turn a tool off for everyone with its switch.

The server checks your files first. If there is a typing mistake in the code, it tells you
the file and the line, and nothing is published. It cannot tell if the tool does the
right thing, so try your change on a page after you publish.


## What you do not need this for

- **Copy messages** (the texts and the menu): change them on the **Copy messages** page.
- **Small changes**: click a tool, then **Code**. You can edit it right in the browser.


## What is in the folder

    HOW TO EDIT.txt      this guide
    versions.json        do not change this one
    copy-info/           the Copy button
    fx-console/          driver search (Ctrl+Space)
    review/              the Review panel and Log Check
    check-locations/     the maps

Every tool folder has a **tool.json** with its settings. The rest is its code.

Files you will most likely want:

    copy-info/tools/copy-info/content.js            the Copy button on Rtelogs
    copy-info/tools/copy-info/zms/content.js        the Copy button on ZMS
    copy-info/tools/copy-info/fortex/content.js     the Copy button on Fortex
    copy-info/tools/copy-info/styles.css            how it looks

    review/tools/review/review.js                   the Review panel
    review/tools/review/review.css                  how it looks
    review/tools/review/engine/rules.js             what Log Check looks for

    fx-console/tools/fx-console/content.js          the search window on the page
    fx-console/tools/fx-console/screen/             the search in the side panel

    check-locations/tools/check-locations/content.js    the maps
    check-locations/tools/check-locations/styles.css    how they look

The kinds of files:

    .js  .mjs    what the tool does
    .css         how it looks: colours, sizes, spacing
    .html        a screen in the side panel
    .json        settings


## tool.json

    id                  the tool's short name. Never change it on an existing tool.
    name                the name people see
    tagline             one line about it
    description         a few lines about it
    sites               the websites it works on
    contentScripts      the files that run on the web page
    backgroundScripts   the files that run behind the scenes
    popup               the screen in the side panel, or null if it has none

In this file, text goes in "quotes", and there is a comma between the lines but not
after the last one. When you add a file that has to run, add its path here too.


## Add a new tool

Make a new folder next to the others, for example `hello`, with these three files.

`hello/tool.json`

```json
{
  "id": "hello",
  "name": "Hello",
  "tagline": "Shows a small note on Rtelogs",
  "sites": ["dash.rtelogs.com", "app.rtelogs.com"],
  "contentScripts": [
    { "js": ["content.js"], "css": ["style.css"] }
  ]
}
```

`hello/content.js`

```js
(() => {
  const note = document.createElement('div');
  note.className = 'hello-note';
  note.textContent = 'Hello from our own tool';
  document.body.append(note);
})();
```

`hello/style.css`

```css
.hello-note { position: fixed; right: 16px; bottom: 16px; z-index: 9999; padding: 8px 12px; background: #fff; border: 1px solid #ccc; }
```

Save them in the folder you are testing, and your Chrome gets the new tool too.

New tools can work on Rtelogs, ZMS and Fortex. Any other website needs a new version of
the extension first.


## Good to know

- **Nothing is deleted by an upload.** If a tool is not in your zip, it stays as it is. To
  delete a tool, click it in the admin and choose **Delete this tool**.
- **A file you delete inside a tool folder is deleted.** The list shows it as "removed".
- **One mistake stops the whole upload.** Either everything is published or nothing.
- **You can keep using the same folder** after you publish. If someone else published in the
  meantime, the server says so and does not overwrite their work. Then download a new copy.
- **Some files are in more than one tool**, such as `shared/server-config.js`. Each tool
  has its own copy. If you change one, look if the others need the same change.
- **Only text files.** Pictures have to be .svg.
- **Never write passwords or keys in a tool.** The code goes to every PC and is not secret.
- **Only upload code you trust.** It runs on every PC of the team, on the pages where they
  are signed in.
