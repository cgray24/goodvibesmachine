# Good Vibes server

One shared pile of good thoughts. The machine (input) writes to it and the wheel (output) reads from it, so a thought written on one device shows up on every screen.

- Node 18 or later. No packages to install.
- `node server.mjs`, then open http://localhost:8787 (the machine) and http://localhost:8787/wheel (the wheel).
- Data is two small JSON files in `DATA_DIR`. They are written atomically and survive restarts. The first run seeds the 6 sample thoughts.

## Settings (environment variables)

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | 8787 | Port to listen on. Azure App Service sets this for you. |
| `DATA_DIR` | `./data` | Where `notes.json` and `settings.json` live. On Azure use `/home/data`. |
| `PUBLIC_DIR` | `./public` | The two pages. |
| `MOD_PIN` | 1234 | The moderator PIN, used only on the **first** run, before `settings.json` exists. After that, change the PIN in the moderator station. |

## How the pages find the server

- Served from this server (`http://` or `https://`), the pages use it automatically. The menu says **SHARED PILE**.
- Opened as a file (`file://`), they fall back to the browser's own storage. The menu says **THIS BROWSER ONLY**. This is the old behavior.
- `?api=https://host` points a page at a server somewhere else. Only reading (`GET /api/notes`) is allowed across sites, so this suits a wheel hosted elsewhere, such as a Korbyt zip.

## API

| Call | Who | What |
| --- | --- | --- |
| `GET /api/notes` | anyone | Approved thoughts in full. Waiting ones come with their text blank. Rejected ones are left out. |
| `POST /api/notes` `{text, buddyId}` | anyone | 3 to 140 characters. Status comes from the policy: `auto` holds flagged words and links, `pre` holds everything, `post` publishes everything. Limited to 12 a minute per address. |
| `PATCH /api/notes/:id` `{status}` | moderator | `approved`, `pending` or `rejected`. |
| `DELETE /api/notes/:id` | moderator | |
| `GET` / `PUT /api/settings` `{policy?, pin?}` | moderator | |
| `GET /api/health` | anyone | |

Moderator calls send the PIN in the `x-mod-pin` header. The server stores only a hash of it.

## Updating the pages

After changing the machine or the wheel, rebuild them (`build.py` in each folder) and run `node pack.mjs` in motion-studio, then copy `public/` here.

## Tests

In motion-studio, `node videos/good-vibes-server/flows.mjs` starts a throwaway server and uses separate browser contexts, which share no storage, as separate devices. It checks 15 things:

- a thought from the laptop reaches the wheel and a phone without a reload
- held thoughts stay hidden and off the wheel until approved
- a wrong PIN is refused
- bad input is rejected
- data survives a restart
- the file fallback still works

## Limits to know

- Run it as **one** instance. The pile lives in memory and in one file, so two copies of the server would drift apart.
- Anyone who can reach the URL can post. Rate limits and the word filter help. For real protection, put it behind sign-in or the company network (see HOSTING.md).
