# Stats server (Node)

The game's stats and the testers-only modes, as a small Node server with no dependencies. It has
the same API as the old Cloudflare Worker in `../worker`, so the site only needs its address in
`../stats-config.js`. Everything is stored in `data/stats.json`.

## Making the upload

```
python pack.py            # server.zip: the code + the private Guess the Gender files
python pack.py --seed     # the same, plus the current counts from Cloudflare (first move only)
```

`server.zip` contains the private files from `../worker/private`, so never share or commit it
(git ignores it).

## On the host

- **Exec:** `node index.js` · **Port:** 3014 · **Build command:** `pnpm install` (installs nothing, harmless)
- **Environment variables:**
  - `SALT`: long random secret text (16+ characters). Signs player and tester passes. Changing it
    signs every tester out and gives every player a new pass (counted as a new player).
  - `GENDER_PASSWORD`: the tester password.

  Instead of environment variables, you can also put them in `config.json` next to `index.js`:
  `{ "SALT": "...", "GENDER_PASSWORD": "..." }` (that file is kept on every upload).
- **Keep on upload:** add `data`, or every upload starts the counts over.

The first start without `data/stats.json` loads `seed.json` (the counts copied from Cloudflare),
if the zip has one. After that, `data/stats.json` is used and the seed is ignored.

## Guess the Gender stats

Testers' answers are sent to `POST /tester/event` (with their tester pass) and counted in
`data/stats.json` under `gtg`: totals per cookie and a few records, nothing about who answered.
Testers see them on the stats page (`GET /tester/stats` and the private `gender-stats.js`, tester pass needed). The logic is in
`gtg-stats.js`. Other visitors never see that section.

## Updating Guess the Gender

Edit the files in `../worker/private/`, run `python pack.py` (without `--seed`), and upload the
zip. `data` is kept, so the counts stay.

## Trying it locally

```
SALT=some-long-test-salt GENDER_PASSWORD=letmein PORT=3914 node index.js
```
Then set `window.STATS_URL = "http://127.0.0.1:3914"` while testing (and set it back afterwards).
