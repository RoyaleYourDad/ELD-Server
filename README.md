# ELD Tools server

The server behind the **ELD Tools Hub** Chrome extension. It keeps the tools the team uses
on Rtelogs, ZMS and Fortex, and everything they share: the team list, copy messages, the
driver list, marks, notes and log problems. You run it on your own computer or server.

The extension has no tools of its own. It downloads them from here and checks for changes
every minute, so a change to a tool does not need a new extension.

## Start

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
npm install
npm start
```

1. Open `http://localhost:8787` and choose the admin password. Do this right away: until
   there is a password, anyone who can open the page can choose it.
2. In the extension, open **Settings**, enter the address of this server and press
   **Connect**.
3. If the extension says there is one step left, turn on the Chrome setting it names.
4. Add your people on the **Team** page, or connect the office site in **Settings**.
5. Someone on the team opens Rtelogs with the extension. The server uses that login to
   get the driver list and to check logs.

`npm start` first stops an older copy of this server that still uses the port.

## The admin

| Page | What it is for |
| --- | --- |
| Overview | What needs attention, for Rtelogs and ZMS separately |
| Log problems | Problems found in logs: assign, close or reopen them |
| Drivers, Companies | The Rtelogs list, and the ZMS drivers someone has reviewed. A driver's page has their log, problems and notes |
| Activity | Who worked on which driver |
| PCs | Who used which PC, when, and what they did there |
| Team | Names, IDs and the Rtelogs and ZMS emails of your people |
| Copy messages | The texts and the menu of the Copy button |
| Extension tools | Edit, test, publish, restore or turn off the tools |
| Change history | Every change, with undo for many of them |
| Settings | Rtelogs logins, driver list, daily log check, office site, password, backups |

Edit the tools on your own PC with **[TOOLS-GUIDE.md](TOOLS-GUIDE.md)**. The same guide is
in the zip you download from the **Extension tools** page.

## Backups

Everything is in one database, `data/eld.db`. The server saves a backup every day in
`data/backups` and keeps the last 14. They are on the same disk, so also keep a copy
somewhere else: **Settings**, **Backups**, **Download**.

To put one back, press **Upload backup**. You see what is in it before anything changes.
It replaces all data, the tools too, and today's data is saved as a backup first. The admin
password stays the same.

**A backup is private.** It has your team's emails and their Rtelogs logins in it.

## Settings file

All of these are optional. Copy `.env.example` to `.env`, change it and restart the server.

| Name | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | The port |
| `HOST` | `0.0.0.0` | `127.0.0.1` lets only this computer connect |
| `ELD_DATA_DIR` | `data` | Where the database and backups are |
| `ELD_ACCESS_KEY` | none | A shared key, 16 characters or more. See below |
| `ELD_TLS_CERT`, `ELD_TLS_KEY` | none | Certificate files, to serve https directly. Set both |
| `ELD_TRUST_PROXY` | off | Set it to `1` behind one reverse proxy, so the server sees real addresses |
| `ELD_HANDOFF_SECRET` | none | Leave empty: this extension does not send one |
| `ELD_HANDOFF_TRUST` | off | `1` saves Rtelogs logins without asking Rtelogs if they work |
| `ELD_MARKS_OPEN` | off | `1` lets anyone who knows an email read and change that person's marks. Leave it off |
| `ELD_PORTAL_URL` | Rtelogs | Address of the Rtelogs API |
| `ELD_ENV_FILE` | `.env` | Another settings file. Set it in the environment, not in the file |

## On the internet

- **Use https**, with your own certificate or a reverse proxy.
- **Set `ELD_ACCESS_KEY`** and enter the same key in every extension, under **Settings**,
  **Access key**. Without it, anyone who can reach the server can read the driver list, the
  copy menu and the code of the tools.
- With an access key set, a Chrome that uses a test code from **Extension tools** loses its
  connection when that code changes or is turned off. Enter the access key there again.
- **Set `ELD_TRUST_PROXY`** behind a proxy. Without it, everyone shares one limit for
  wrong passwords and requests.

What is protected with or without a key:

- The team list, all admin pages and every change to tools or settings need the admin password.
  Five wrong passwords lock that address for 30 seconds. The admin signs out by itself 4 hours
  after signing in.
- The extension only gets the details of the person signed in on that PC. Marks, notes and
  problems need that person's own Rtelogs login. ZMS logins cannot be checked, so on ZMS a
  person proves who they are with their Rtelogs login or the access key.

Good to know:

- **Rtelogs logins are stored readable** in the database, because the server has to use
  them. Protect the `data` folder.
- **Rtelogs does not say whose login it is.** The server refuses a login that already belongs to
  someone else, but cannot check who owns a new one.
- **The admin password controls code on every PC**, because tools run on the pages where
  your team is signed in. Choose a strong one.
- Run only one server on a `data` folder.

## For developers

| Command | What it does |
| --- | --- |
| `npm start` | Builds the admin and starts the server |
| `npm run dev` | The same, and restarts when a server file changes |
| `npm run build` | Builds the admin from `web/` into `public/` |
| `npm test` | Runs a real server on a spare port, with stand-ins for Rtelogs and the office |
| `npm run check:encoding` | Finds broken characters in the source files |

```
server.js      starts everything
src/app.js     every address the server answers
src/           one file per subject: tools, marks, checks, office, restore and so on
web/           the admin pages
runtime/       lets a tool's side panel screen talk to the extension
seed/          the tools a new server starts with
test/          the tests
data/          your data. Never on GitHub
```

A new `data` folder starts with the tools from `seed/`. Data from the old version of this server
(`.json` files) is converted on the first start, and the old files are kept in
`data/old-server-files`.

To publish a tool from a script, get a token with `POST /api/admin/extension-token` and
`{ "password": "..." }`, then send `PUT /api/tools/<id>` with `{ "files": { ... } }` and
the header `x-admin-token`. The files you send replace all files of that tool.

## License

MIT, see [LICENSE](LICENSE).
