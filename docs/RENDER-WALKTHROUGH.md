# Public Pub Quiz on Render: a step-by-step walkthrough

This guide takes you from creating a public quiz to running it and removing the
hosting afterward. The app supplies the player QR code and password-protected host
console; you do not need to install Docker or generate a QR code on another site.

The Render URL in this guide is an example. Replace `YOUR-SERVICE.onrender.com`
with the actual URL Render gives you. Until the service exists, there is no final
QR code to generate.

## 1. Before you start

You need a Render account, a payment method if Render requests one, a laptop for
the host console, a screen or TV for the questions, and phones with internet
access. Players do not need Render accounts or the host password. The app
accepts up to 100 registered players; that limit is not a tested capacity
guarantee.

Choose a strong, unique host password and keep it in a password manager. You
will enter it privately in Render, not in this guide, a URL, a QR code, or a
question pack. Prepare your questions in advance, or write them in the host
console in step 5.

**Cost:** The Blueprint uses one paid `0.5c-512mb` web service and 1 GB of
disk. Check [Render pricing](https://render.com/pricing) and your dashboard
before approving; at $7/month for compute and $0.25/GB/month for disk, the
baseline is $7.25/month before taxes and overages. Setup and rehearsal use
billable resources too.

Use the paid plan and a disk for this walkthrough. Render's Free plan cannot
attach a disk and can lose the quiz on a restart or spin-down.

## 2. Publish on GitHub and deploy the Render Blueprint

1. Review `git status --short` and `git ls-files`. Only source, public sample
   packs and deployment instructions belong in the repository. Never commit
   `.env` files, `.data`, real questions/answers, or exported results.
2. With the Git tree committed, either create an empty **public** GitHub repo
   and push `main`, or use the [GitHub CLI](https://cli.github.com/):

   ```sh
   gh auth login
   gh repo create pub-quiz --public --source=. --remote=origin --push
   ```

3. Sign in to the [Render Dashboard](https://dashboard.render.com/). In your
   **Hobby** workspace, select **New** > **Blueprint**, connect GitHub, and select
   the newly published `main` branch. Review [`render.yaml`](../render.yaml)
   before applying. It configures one Node 22 web instance, the paid
   `0.5c-512mb` plan (0.5 CPU / 512 MB), a 1 GB disk at `/var/data`, HTTPS-only
   cookies, and `/healthz`. Render supplies the port and external URL.
4. Enter a strong unique `HOST_PASSWORD` (at least 12 characters) when
   prompted. Keep it in Render, not in source. The service refuses to start
   on Render without one. Leave `PUBLIC_URL` unset unless you use a custom domain.
5. Apply the Blueprint after reviewing cost and wait for the service to become **Live**.
   Auto-deploys are off; after future pushes, deploy manually between events.
   The service is public as soon as it is live; do not share the player URL
   until you are ready for guests. Open the service in the dashboard and copy
   its actual `https://...onrender.com` URL.

For the remaining steps, suppose Render gave you
`https://YOUR-SERVICE.onrender.com`. Use your own address wherever this example
appears. If the deployment fails, check the service's **Deploys** and **Logs**
pages. Confirm the branch, environment variables, and disk mount before retrying.

## 3. Check storage and host protection

Open these addresses in a browser, replacing the example hostname:

1. `https://YOUR-SERVICE.onrender.com/healthz` must show both `"ok":true`
   and `"persistent":true`. Also check the Render service's **Disk** page:
   a persistent disk must actually be mounted at `/var/data`. The health flag
   checks writability at startup; by itself it does not prove that the path is
   backed by a Render disk. You will also test a restart in step 7.
2. If `persistent` is false, or no disk is attached at `/var/data`, **stop before
   relying on this deployment**. Check `DATA_DIR`, the disk mount, and Render's
   logs. Do not assume a `200 OK` means data is durable.
3. `https://YOUR-SERVICE.onrender.com/api/host/status` must include
   `"configured":true` and `"passwordFromEnv":true`. If not, set
   `HOST_PASSWORD` in Render's **Environment** page and choose **Save and
   deploy**. Wait for the new deployment and check again. Do not use the
   first-visitor password setup page.
4. Open `https://YOUR-SERVICE.onrender.com/api/host/settings` in a private
   browser window. It should show `{"error":"Host login required"}` (HTTP 401).
   The `/host` page itself is public, but its controls and data require login.
   In that private window, try one incorrect password at `/host` and confirm
   it is rejected. Avoid repeated guesses: the app rate-limits failed logins.
5. In your normal browser, open `https://YOUR-SERVICE.onrender.com/host`,
   enter the password, and select **Log in**. Keep this tab private: it shows
   the correct answers. Players should never need this password.

## 4. Set the player URL and get the QR code

1. In the host console, select **Settings**.
2. Under **Screen & joining**, leave **Game URL for the QR code** blank to use
   Render's HTTPS URL automatically. To override it, enter the exact public
   player origin, for example:

   ```text
   https://YOUR-SERVICE.onrender.com
   ```

   Use `https://` and the real hostname. Do not add `/host`, `/display`, or a
   home-network address. Select **Save settings**.
3. Check the **Players will open** text in Settings. Also open
   `https://YOUR-SERVICE.onrender.com/api/info` and confirm that `joinUrl`
   is exactly your public Render URL. A saved Game URL takes precedence
   over `PUBLIC_URL`, so changing the environment variable alone cannot fix
   an old saved address.
4. Select **TV screen** in the host console, or open
   `https://YOUR-SERVICE.onrender.com/display`. While the game is in the
   lobby, the app generates and displays the join QR code automatically, with
   its destination printed beneath it. No separate QR service is needed.
5. To save or print the same QR image, open
   `https://YOUR-SERVICE.onrender.com/api/qr/join.svg` and use your browser's
   save or print function. This URL is the **image**; the encoded destination
   should be the player URL from step 2.
6. On a phone, turn off Wi-Fi and scan the displayed or printed QR code using
   mobile data. Check that it opens the Render **player** page, not the host
   or TV page. Enter a test name and select **Join game**; the name should
   appear on the lobby screen. Leave the game before the automated rehearsal.

Repeat the scan after changing the Game URL or recreating the service. A
printed QR code for an old Render URL will not follow the new one.

## 5. Add your questions

You can create a pack in the browser or import a file. A pack is saved
separately from loading it into the game.

### Write questions in the browser

1. In `/host`, select **Questions** > **Write questions in the editor
   instead**. Give the pack a title.
2. Enter the first question and its answers. For **Multiple choice**, select
   the radio button beside the one correct answer. Fill or remove unused
   answer rows; each question needs 2 to 6 answers.
3. Choose **True / False** for a true/false question, or **Select all that
   apply** and tick every correct answer for a multi-select question. A
   multi-select response must match all the correct answers exactly.
4. Select **+ Question** and repeat. Optional per-question time, points, and
   speed settings override the defaults in **Settings**.
5. Select **Save pack**. Fix any reported validation errors and save again.
   The pack should appear under **Question packs**.

### Or paste/upload a pack

1. In **Questions**, enter a **Pack title**. Paste text, CSV, or JSON into
   **Questions**, or choose a `.txt`, `.csv`, or `.json` file. For a
   spreadsheet, export it as CSV first; `.xlsx` files cannot be uploaded
   directly. Use the template links on this page if helpful.
2. For a small practice pack, paste this example with **Format** set to
   **Detect automatically**:

   ```text
   Title: Practice quiz

   Q: What is the capital of France?
   * Paris
   - London
   - Madrid

   Q: The Sun is a star.
   TF: true

   Q: Which numbers are prime?
   * 2
   * 3
   - 4
   ```

   `*` marks a correct answer, `-` marks a wrong answer, and blank lines
   separate questions. Multiple starred answers make a multi-select question.
3. Select **Check** and review the reported question types and correct
   answers. Correct any errors, check again, then select **Save pack**.
4. In **Question packs**, select **JSON** beside your real pack to download a
   backup containing its questions and answers. Keep that file private.
   Packs saved on your home server are not automatically copied to Render:
   export them there as JSON, then upload them here.

### Load the pack for play

1. Select the **Game** tab. Under **Load questions**, tick the pack or packs
   you want. Use the practice pack for rehearsal so you do not reveal the
   real questions early.
2. Optionally select **Shuffle question order** or limit the number of
   questions. Select **Load into game**.
3. Check the question count and **Run sheet**. Loading is allowed in the
   lobby or after the game ends. If you edit a pack after loading it, load it
   again before starting: the run sheet uses the previously loaded copy.

## 6. Rehearse the full game

Do this before inviting guests, using the same venue network, screen, and
representative phones if possible.

On a **fresh rehearsal service with no players or loaded questions**, first
run the automated rehearsal from your checkout (Node 22+, after `npm ci`).
It joins 25 temporary players, keeps all their live streams and a TV stream
open, submits answers concurrently, checks the reveal and reconnects one
player. It loads a single built-in sample question and leaves the rehearsal
players and game in place; do not run it against an active contest. Use the
same shell to enter the password privately and clear it afterward (Bash):

```bash
read -rs -p 'Host password: ' HOST_PASSWORD; echo
HOST_PASSWORD="$HOST_PASSWORD" node scripts/rehearse-quiz.mjs https://YOUR-SERVICE.onrender.com
unset HOST_PASSWORD
```

Check the reported phase/answer times and the Render dashboard's CPU and
memory during the run. Start a new contest to clear the synthetic players
before the manual rehearsal below, or preserve them temporarily for the
restart check in step 7. A local pass does not measure Render or venue Wi-Fi.

1. Open `/host` on the laptop and `/display` in a separate window or tab.
   Connect the TV by HDMI as an **extended** display and move the display
   window there, or cast **only the display tab** from Chrome. Do not mirror
   the host console or your entire desktop: the host view contains answers.
2. Have at least two phones on mobile data scan the QR code and join with
   different test names. Check that the names appear on the TV and in the host
   **Players** list. Separate phones or browser profiles represent separate
   players.
3. Load the practice pack and select **Start game**. Submit correct and wrong
   answers; also try leaving one unanswered. For multi-select, choose all
   desired options and press **Submit answer**. A submitted answer cannot be
   changed.
4. When the timer ends, or everyone answers if early close is enabled, answers
   lock. Select **Reveal answer** to score and show the result on the TV.
   If automatic reveal is enabled, it happens without that click. Follow the
   main button through the next question, leaderboard, and final results.
   Try **+10 s** and **Reveal now** during a question.
5. Turn airplane mode on and off on a test phone; confirm it catches up.
   Reload the display tab and confirm it returns to the current game. For a
   two-hour event, also leave a phone and the display open for more than
   100 minutes, then make a game change and confirm both screens update.
   Render documents a 100-minute HTTP response limit; the app is designed to
   reconnect, but the actual venue connection must be tested.
6. Select **Results CSV** in the host's **Game** tab and open the downloaded
   file. It contains rank, name, and score; it is not a complete game backup.

## 7. Test a restart, then prepare the real contest

Only do the restart during rehearsal, never during the live game:

1. Note the test players, scores, saved pack, and Game URL. In Render, open
   the service's **Deploys** page and select **Manual Deploy** > **Restart
   service**. Wait until it is live again.
2. Open `/healthz` again and check `"persistent":true`. Log in to `/host`
   again: host sessions do not survive a restart.
3. Confirm the test players and scores, the saved pack, and the Game URL
   survived. A test phone should recover its player identity in the same
   browser. Scan the printed QR again, or open `/api/qr/join.svg` to scan it;
   the lobby QR is not shown while the game is on the final-results screen.
   If data or the URL did not survive, stop and resolve storage before quiz
   night.
4. In **Game**, select **New contest** and confirm. This removes rehearsal
   players, scores, and their player identities while keeping the loaded
   questions. **Reset scores** alone does not remove players.
5. Tick your real pack or packs under **Load questions** and select **Load
   into game**. Confirm the lobby has zero players and the right question
   count. In **Settings**, choose the question time, points, leaderboard
   frequency, early close, and automatic reveal behavior. Speed bonus is off
   by default; leaving it off avoids rewarding network speed. Check the run
   sheet for per-question overrides.

Leave the service running through the event, or delete it and repeat
deployment and QR setup later. Recreating it can change the URL and loses
anything not exported first. Billing continues while resources exist.

## 8. Go live and run the quiz

1. Before guests arrive, confirm `/healthz` and `/api/info`, log in at
   `/host`, open `/display` on the TV, and check the lobby and question count.
   Keep the laptop powered and awake. Have the offline pack backup and a
   paper scoresheet available.
2. Share the QR code or the plain `https://YOUR-SERVICE.onrender.com` player
   URL. Players scan it, enter a name, and select **Join game**. Wait until
   everyone is ready and check the player count.
3. Select **Start game**. For each question, watch the timer and answer count.
   The main button changes to the next action: lock answers, reveal, show a
   leaderboard or next question, and eventually show final results. Use
   **+10 s** or **Reveal now** when needed.
4. Unless you changed the defaults, answers close early when everyone has
   answered, automatic reveal is off, and a leaderboard appears every three
   questions. Players see their answer was submitted; the correct answer is
   revealed on the TV.
5. Do not redeploy, change Render environment variables, reset scores, return
   to the lobby, or start a **New contest** during the quiz.
6. If one phone freezes, reconnect it or reload in the **same browser** and
   at the same hostname; its player identity is stored in a cookie. Do not
   clear cookies or join again in another browser. If the cookie is lost, the
   host can remove that player using the **x** in the Players list so they can
   rejoin, but this loses their in-app score; record it on paper first.
7. If the service restarts, wait for it to come back, log in to `/host`
   again, and check the current phase and scores. The question timer does not
   pause during an outage, and very recent or unsubmitted answers might be
   lost. Do not press **New contest** to recover. If necessary, explain the
   situation and use the paper scoresheet; the app has no manual score editor.
8. After **Final results**, download **Results CSV** before removing hosting.

## 9. Stop charges after the event

1. Confirm you have the real question pack's JSON backup and the results CSV.
   The CSV is not a full restore of the game. If you need the full on-disk
   state, use [Render's disk-transfer instructions](https://render.com/docs/disks#transferring-files)
   before deleting the disk.
2. In Render, open this quiz service's **Settings** and choose **Delete Web
   Service**. Read the confirmation carefully: deleting the service and its
   associated disk permanently removes the quiz data. Confirm only when you
   are ready.
3. Check the dashboard and billing page for any disk or service belonging to
   this quiz that remains, and delete it if appropriate. Do not delete other
   projects. Closing browser tabs does not stop billing; retaining a disk can
   still incur storage charges.

## Reference

Render's [Blueprint reference](https://render.com/docs/blueprint-spec),
[persistent disks](https://render.com/docs/disks),
[web-service configuration](https://render.com/docs/web-services),
[billing FAQ](https://render.com/docs/faq), and
[streaming response guidance](https://render.com/articles/sse-vs-websockets-llm-streaming)
describe the provider behavior used above. Dashboard labels and prices can
change. The actual Render deployment, disk permissions, QR scan, venue
connectivity, and player capacity must be verified during your rehearsal.
