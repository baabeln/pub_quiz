# Pub Quiz

A trivia night for the living room. The TV shows the questions, everyone answers on their
own phone, and the reveal shows who picked what.

* **TV screen** (`/display`): lobby with a QR code that opens the game,
  questions with a countdown, the answer reveal with everyone's picks, leaderboards and a
  final podium. Cast it to a Chromecast from Chrome.
* **Phones** (`/`): pick a name (saved in a cookie for the contest), then tap answers.
  Phones never say whether an answer was right, so nobody can read the result off a
  neighbour's screen. Results only appear on the TV.
* **Host console** (`/host`): load question packs, run the game, tweak each question, and
  set the game URL and rules.

For a public event, follow the [Render deployment and quiz-night walkthrough](docs/RENDER-WALKTHROUGH.md).

## Running a quiz night

1. Open `/host` on your quiz server. On a local server without `HOST_PASSWORD`, the
   first visitor chooses the password. Set a strong `HOST_PASSWORD` before exposing
   the app publicly; the Render service requires it at startup.
2. **Settings**: check the game URL shown to players. When the quiz is published on a
   public HTTPS address, set the game URL to that address so guests can join from mobile
   data or any Wi‑Fi without joining your home network. Set the defaults: seconds per
   question, points, the ⚡ speed bonus, and how often the leaderboard appears.
3. **Questions**: upload or paste a pack, or use a sample pack to try it out.
4. **Game**: tick one or more packs and click **Load into game**.
5. Open the **TV screen** in Chrome and cast it: Chrome menu ⋮ → **Cast…** → pick the
   Chromecast → **Sources → Cast tab**. Everyone scans the code and joins.
6. Press the big button to go through the game. It always does the next sensible step:
   start → lock answers → reveal → leaderboard (every N questions) → next question → final
   results. You can also extend the timer (+10 s), reveal early, show the leaderboard at any
   point between questions, or end the game.

Answers close when the timer runs out, or as soon as everyone has answered (this can be
turned off). A new contest makes everyone join again. **Reset scores** keeps the players.

### Scoring

A correct answer is worth the question's points (100 by default). With the ⚡ speed bonus,
a correct answer earns between half and all of the points, scaled by how much time was
left. Wrong answers and no answer score 0. For *select all that apply*, the answer has to
match exactly. Speed bonus, points, time and format can be set per question in the pack,
or changed in the host console's run sheet before the question is asked.

## Question formats

Every pack is checked before it is saved, and every problem is reported with its line, row
or question number. Answers given as "correct + wrong" lists are shuffled when a game is
loaded. Options you list in order stay in that order. Templates can be downloaded from
the Questions tab and are in [`public/templates/`](public/templates/).

Three question types are supported. You can name the type, or leave it out and it is
inferred from the answers:

| Type | Rule |
|---|---|
| `multiple_choice` | 2–6 options, exactly one correct |
| `true_false` | the options True and False |
| `multi_select` | 2–6 options, one or more correct ("select all that apply") |

Optional per question: `time` (5–300 s), `points` (0–10000), `speed` (on/off), `category`,
`image` (an `https://` URL), `shuffle` (on/off).

### Spreadsheet (CSV)

Use one row per question. The `question` and `correct` columns are required. Any number of
`wrong…` columns can follow. A cell can hold several answers separated by `|`. Comma,
semicolon and tab delimiters are all detected.

```csv
type,question,correct,wrong1,wrong2,wrong3,time,points,speed,category
,What is the capital of France?,Paris,Lyon,Marseille,Nice,20,100,off,Geography
true_false,The Pacific is the largest ocean.,true,,,,15,,,
multi_select,Which are prime?,2|3,4,9,,30,200,on,Maths
```

### Plain text

Separate questions with blank lines. Mark correct answers with `*` and wrong ones with `-`.

```text
Title: Friday quiz

Q: What is the capital of France?
* Paris
- Lyon
- Nice
time: 20

Q: The Pacific is the largest ocean.
TF: true

Q: Which are prime?
* 2
* 3
- 4
speed: on
```

### JSON

```json
{
  "title": "Friday quiz",
  "defaults": { "time": 20, "points": 100 },
  "questions": [
    { "question": "What is the capital of France?", "answers": ["Paris"], "wrong": ["Lyon", "Nice"] },
    { "question": "The Pacific is the largest ocean.", "tf": true },
    { "question": "In order", "options": [{ "text": "First" }, { "text": "Second", "correct": true }] }
  ]
}
```

You can also write and edit questions in the browser editor. Built-in sample packs are
read-only: use **Copy & edit**. Any pack can be exported as CSV or JSON.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address |
| `DATA_DIR` | `/data` in the image | Packs, settings, host password hash and the live game are saved here. If it is unset or not writable, everything is kept in memory and lost on restart (the host console warns about this) |
| `HOST_PASSWORD` | unset | A fixed host password. If unset, it is chosen on first visit to `/host` and stored hashed |
| `PUBLIC_URL` | unset | Join QR URL. A saved Settings URL takes precedence; otherwise the app falls back to Render's public HTTPS URL or the address used to open the TV page |
| `QUIZ_TITLE` | `Pub Quiz` | Default title |
| `TRUSTED_PROXIES` | unset | Comma-separated proxy IPs (Traefik) whose `X-Forwarded-For` is trusted for the host-login rate limit |
| `SECURE_COOKIES` | `false` | Mark cookies `Secure`. Turn it on when every browser reaches the app over HTTPS (for example behind a tunnel or reverse proxy); player and host cookies then do not work over a plain-HTTP port |

The app does not store or show Wi‑Fi credentials. Settings saved by older versions that
contained Wi‑Fi details are cleaned up on startup.

### Network notes

Phones must be able to reach the game URL. A private LAN address may not be reachable
from an isolated guest network or mobile data. Use a public HTTPS deployment for players
outside your LAN, and verify the QR from a phone with Wi-Fi turned off.

## Development

```sh
npm install
npm test              # node:test unit and HTTP tests
npm run dev           # http://localhost:8080, data in ./.data
docker compose up --build
```

There are no front-end build steps. `public/` is served as-is, using plain ES modules and a
strict Content-Security-Policy. The server uses Node's `http` module with Server-Sent Events
for live updates. Its only runtime dependency is [`qrcode`](https://www.npmjs.com/package/qrcode).

## Deployment

Use the [Render Blueprint](render.yaml) to deploy from GitHub. It provisions one Node
web service and a 1 GB disk; no database or cache is required. Do not add replicas:
game state and live connections are process-local. Deploy updates manually between
events. See the [walkthrough](docs/RENDER-WALKTHROUGH.md) for publication, the public QR
check, and a 25-player rehearsal.
