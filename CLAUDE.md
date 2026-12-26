# GYMandmeal: Claude Code context

Simple Hebrew (RTL) workout and nutrition planner for trainees (Nofar first). Ofek is admin and sees everything a trainee plans and does, and also trains in the app as a trainee himself. Tracked in Linear as PSY-103 (workouts) and PSY-104 (nutrition). Live at https://gy-mandmeal.vercel.app.
Ofek's own ACL rehab stays in the separate ACL-Tracker repo.

**Stack:** Vite + React 19, plain JSX, one CSS file (`src/index.css`), the Heebo font bundled with the app (`@fontsource-variable/heebo`, not Google Fonts), Firebase Auth (Google + email/password) + Firestore with an on-device cache (works offline, syncs later).
It uses the same Firebase project as ACL-Tracker. Security rules live in that repo's `firestore.rules`.

## Working with Ofek
- Ofek is Head of Product. Claude acts as CTO: pushes back when something is risky, keeps things simple and cheap, and avoids regressions.
- **Reply in short Hebrew.** When Ofek needs to do something (console setup, a deploy step, a phone test), say so first, briefly and explicitly. Code, commits, Linear and this file stay in English.
- Ask clarifying questions before building anything non-trivial, using clickable options when possible.
- Linear: team "Psytohretpy app" (issues PSY-103 and up belong to this app). Open an issue for each feature, and mark it Done when it ships.
- Always ask first: touching `.env*` or secrets, Firestore rules (they live in the ACL-Tracker repo and are pasted into the Firebase console by Ofek), deleting data, and anything that costs money.
- Test before pushing: a production build, plus a throwaway mock harness (fake auth and in-memory `data.js`) for UI flows at phone size. Delete the harness before committing. For Firestore writes, a harness outside the repo can run the real app and `data.js` against the Firebase emulators (`npx firebase-tools emulators:start --only firestore,auth` with ACL-Tracker's `firestore.rules`), with `./firebase` swapped for a copy that calls `connectFirestoreEmulator` / `connectAuthEmulator`.

## Files
- `src/App.jsx`: auth, admin detection, trainee switcher, tabs (תכנון / אימונים), and the shared workouts listener
- `src/firebase.js`: Firebase setup. Auth uses `initializeAuth`, not `getAuth`: on phones and Safari, `getAuth` loads Google's sign-in helper (an iframe) on every open and waits for it before restoring the session. Here it loads at startup only when nobody was signed in on the device (`gym_signed_in_v1` in localStorage). If the login screen comes up without it (sign-out, expired session), App.jsx reloads once to load it, because the Google popup needs it ready when the button is tapped. `Login.jsx` passes `browserPopupRedirectResolver` to `signInWithPopup`
- `vite.config.js`: React and Firebase build into their own `vendor-*.js`, which keeps its name until they're upgraded (the font's CSS lands in `vendor-*.css` the same way). After a deploy, phones download only the app's own code (~25 KB gzipped, against ~250 KB for the libraries)
- `index.html`: preconnects to the Auth hosts (`securetoken`, `identitytoolkit`: `crossorigin`, since Auth's requests carry no cookies) and to Firestore (no `crossorigin`: its channel sends credentials), so the connections open while the code loads. `#root` starts with the same "טוען…" as App's loading screen
- `src/data.js`: all Firestore reads and writes. Every write logs a usage event through `trackWrite`
- `src/track.js`: usage logging for product analysis (PSY-122). By itself it logs every tap on a button or link (its label), each screen and its time in the foreground, select and date changes, the app opening, going to the background and coming back, startup speed (`auth_ready`, `app_ready` with `fromCache`), the network going off and on, crashes, failed loads (an animation GIF), console errors and warnings, and every `.error` / `.info` shown on screen. App.jsx and a few screens add workout start / resume / discard, exercise swaps, trainee switches and new records. Events wait in a capped outbox in localStorage (`gym_events_v1`, 600 events, so the workout draft always fits) and go out within 30 s, at 40, when the app goes to the background, and just before sign-out
- `src/dates.js`: local "YYYY-MM-DD" date helpers. Weeks start on Sunday. Never use `toISOString()` (it's UTC)
- `src/Planner.jsx`: week strip and the combined day view (workouts and meals), missed workouts, start a workout. A finished workout with a log has no "הסרה": it's removed by deleting its log in History, so the week and History can't drift apart
- `src/Overview.jsx` + `src/weekSummary.js`: admin-only "סקירה" tab. The admin opens on their own plan, like any trainee. One card per trainee with the week's workouts done/due, meals eaten/due, and missed workouts. Reads each trainee's week once with `fetchWeek`
- `src/WeekNav.jsx`: week arrows shared by the planner and the overview
- `src/DayMeals.jsx`: a day's meals: add (or "הוספה + אכלתי" for today and earlier), edit, "אכלתי" / "אכלתי משהו אחר", a photo per meal, and copy the day's meals to another date
- `src/photo.js`: shrinks a picked photo on the phone (longest side 1000px, JPEG data URL, ~100 KB)
- `src/MealPhoto.jsx`: a meal photo's thumbnail (loaded only when shown) and the full-size viewer, which hosts "החלפת התמונה" / "הסרת התמונה"
- `src/meals.js`: meal slots, sorting, duplicate check, and autocomplete suggestions
- `src/exerciseLibrary.js`: the exercise library, 107 common exercises in Hebrew by muscle group and precise muscle (`muscle`: quads, hamstrings, calves, upper chest…), each with a checked `demo` (or `video`), plus aliases. `findExercise(name)` does a loose match
- `src/swapSuggest.js`: suggested replacements for "החלפת תרגיל" (`suggestSwaps`)
- `src/session.js`: pure logic for a workout in progress (build from a template and last time's sets, copy a set down, convert to a log, localStorage draft)
- `src/WorkoutSession.jsx`: doing a strength workout, one exercise at a time. The summary shows new personal records and has a date field (log a past day). "החלפת תרגיל" swaps an exercise for this session only (`swapExercise`), with up to 4 suggested replacements a tap away. After typing in a set, "↓ העתקה לסטים הבאים" copies what was typed to the sets below it (`copySetDown`). When last time hit the target, "↑ להעלות ל-…" fills a heavier weight (`weightUpFor`)
- `src/ActivitySession.jsx`: finishing an activity workout (Pilates, a class, a run): effort 1–10, minutes, a note and the date, with no sets, plus distance and pain when the workout asks for them
- `src/painRun.js` + `src/PainFields.jsx` + `src/SwellingPrompt.jsx`: runs and pain tracking (PSY-126): pace, labels, the pain/swelling pickers, and the planner's next-day swelling question
- `src/History.jsx`: finished workouts with every set (records marked 🏆), plus a "by exercise" view (`Progress.jsx`: a small SVG chart and a list). Editing a log is `LogEditor.jsx`; the admin's note on a trainee's log is `CoachNote.jsx`. Deleting a log undoes its plan item
- `src/records.js`: personal records and per-exercise progress, computed on the device from the loaded logs
- `src/hebrew.js`: count wording ("תרגיל אחד", not "1 תרגילים")
- `public/sw.js`: offline app shell (production only). Pages are network-first. The cached copy is used offline, or when the network hasn't answered within 3 s (a weak gym signal), and the late network copy is cached for the next open. Hashed `/assets/*` are cache-first. A new page replaces the cached one only once all its assets are cached, so the cached page always opens offline. The font files are named in the CSS, not the page: they're cached the first time they're shown (only the subsets in use) and kept while the CSS names them. Firebase passes through
- `public/manifest.webmanifest` and the icons: install to the home screen. The icons were generated by a pure-Python script (a white dumbbell on #2563eb)
- `src/WorkoutList.jsx`, `src/WorkoutEditor.jsx`: the workout library
- `src/Login.jsx`: Google, plus email and password (sign up, sign in, reset password)
- `api/` (Vercel functions) + `oauth.html` / `src/consent/main.jsx` + `vercel.json`: the Claude.ai connector (PSY-127, below). `api/_lib/firestore.js` is the Firebase REST client shared with `scripts/lib.mjs`

## Data model (`trainees/{uid}`, owner or admin only)
```
trainees/{uid}                 { name, email, lastSeenAt, afterWorkoutMessage, afterWorkoutMessageFrom, afterWorkoutMessageShownAt }
trainees/{uid}/workouts/{id}   { name, kind: strength|activity, durationMin, note, tracksDistance, tracksPain, exercises: [{ name, sets, reps, weight, note, demo, video }], createdAt, updatedAt, updatedBy }
trainees/{uid}/plan/{id}       { date: "YYYY-MM-DD", workoutId, workoutName, doneAt, logId, createdAt, createdBy }
trainees/{uid}/meals/{id}      { date, slot: breakfast|lunch|dinner|snack, text, eatenAt, actual, photoId, createdAt, createdBy }
trainees/{uid}/mealPhotos/{id} { mealId, date, image (JPEG data URL), width, height, createdAt, createdBy }
trainees/{uid}/logs/{id}       { kind, workoutId, workoutName, date, startedAt, finishedAt, note, planId, unplanned, loggedBy, effort, durationMin, exercises: [{ name, sets: [{ weight, reps }] }],
                                 tracksDistance, distanceKm, tracksPain, painDuring, painAfter, swelling, swellingAt,
                                 coachNote, coachNoteAt, coachName, coachNoteSeenAt, editedAt, editedBy }
trainees/{uid}/mcpGrants/{id}  { client, status: pending|active, refreshNonce, createdAt, activatedAt, lastUsedAt }
trainees/{uid}/events/{sessionId} { startedAt, device, build, ua, standalone, viewport, events: [{ seq, at, event, screen, ...props }] }
```
Admin is `config/settings.adminEmail`, the same source the rules' `isAdmin()` reads. The admin also gets a trainee doc (listed as "(אני)" in the switcher), so they plan and log their own training here.
The app doesn't wait for the admin check: everyone opens on their own plan at once. The admin's extras (overview, switcher) start from the last answer on the device (`gym_admin_v1` = the admin's uid) and follow the server once it answers (`fetchIsAdmin` returns null when it can't). The flag only shapes the screen; the rules decide what anyone can read.
A plan item is done when `doneAt` is set: by "סימון כבוצע", or by finishing a workout, which also sets `logId`. It's missed when its date is before today and it isn't done.
Finishing a workout writes the log and updates the plan item in one batch (`finishSession`). A planned workout moves to the day it was done; an unplanned one gets a new plan item (`unplanned: true` on the log).
A workout in progress lives in localStorage (`gym_session_v1_{traineeUid}`) until it's saved or discarded. Only sets marked ✓ are saved.
"Last time" matches exercises by normalized name across the latest 100 logs. `listenLogs` sorts them on the device by `date`, then `finishedAt`, since a log can be dated to a past day or have its date edited. A log for a past day has `startedAt: null` (no real duration). Editing a log's date moves its plan item too (`updateLog`).
A coach note is new for the trainee while `coachNoteSeenAt < coachNoteAt`: a dot on the History tab and a badge on the log, cleared when they open it.
`afterWorkoutMessage` is a one-time personal message from the admin, shown in a popup (`AfterWorkoutMessage.jsx`) to that trainee only, after their next workout finished or marked done on their own account. Closing it sets `afterWorkoutMessageShownAt`. There's no UI to write it; it's set from Claude Code (below).
A meal is eaten when `eatenAt` is set. `actual` is set when something else was eaten; the plan text is kept and shown crossed out. Meals are read in a 120-day window (`listenMeals`) to keep Firestore reads under the free quota.
A meal photo is its own doc in `mealPhotos`, and the meal keeps only `photoId` (missing or null means no photo), so the meals listener stays small. A photo is read only when its meal is shown, from the on-device cache after the first time (`fetchMealPhoto`), since a photo never changes: replacing it writes a new doc and deletes the old one in one batch. Deleting a meal deletes its photo (in the app and in `push.mjs`). A meal's `text` is empty when a photo stands in for it; copying meals copies text only and skips photo-only meals.
`workoutName` is copied into each plan item so it still reads right after the workout is renamed or deleted.
Usage events live under the user who acted; an admin's action on a trainee's data carries `trainee: <uid>`. One doc per session, named `YYYY-MM-DD_HHMMSS_xxxx` (local time): a session starts on each page load, and after 30 minutes in the background or idle. Events before sign-in (the login screen) join the session of whoever signs in. They're appended with `arrayUnion`, so sending the same events again changes nothing. `device` is a random id per browser (`gym_device_v1`), `build` the commit (`dev` locally).

## Product decisions
- Date planner: a week strip, and workouts are placed by hand. Nothing is auto-scheduled and there's no recurrence, and no "copy last week" (Ofek removed it, 2026-10-31: it copied one-off meals like a Friday sabich into the next week). A day's meals can still be copied to another day by hand.
- A missed workout stays on its date as "not done" (red dot, badge), with a one-tap "move to today" and "הסרה" in that day's view. There is no "missed" card above the week (Ofek, 2026-12-26: six stacked rows pushed today below the fold, and moving them all to today would pile up sessions, which makes no sense for rehab runs).
- Logging is weight × reps per set, showing last time's values.
- An exercise can be swapped mid-workout (a busy machine, say) until one of its sets is marked done. The swap applies to that session only: the log gets the new name and the workout template keeps the original. Target weight and note are dropped because they belonged to the original.
- Swap suggestions (Ofek, 2026-12-05, PSY-124): "החלפת תרגיל" shows up to 4 library exercises as one-tap buttons above the free-text field. One list: the same precise `muscle` first, then the same `group`; within each, what the trainee has done (counted in the latest 100 logs, no extra reads) most often first, then the rest in library order. Shown in the trainee's own spelling when they logged it under an alias. An exercise already in the workout is never suggested (matched by library entry, so an alias counts), but typing a duplicate by hand is allowed. An exercise not in the library gets no suggestions. No equipment filter (a busy machine still leaves other options). The swap event carries `suggested` (the place, 1–4, or null when typed). Every new library line needs a `muscle`.
- Heavier weight (Ofek, 2026-12-05, PSY-125): when last time every set used the same weight (above 0), there were at least as many sets as planned, and each reached the target reps, the workout shows "בפעם שעברה הגעתם ליעד עם 40 ק״ג" and a button "↑ להעלות ל-42.5 ק״ג": +1 kg under 10 kg, +2.5 kg from 10 kg. The tap fills the new weight into the sets not yet marked ✓; nothing changes without it. It shows only while no set is ✓ and some set is still below the new weight. No target reps, mixed weights or bodyweight: no suggestion (more reps for bodyweight may come later). Logged as `weight_up_shown` (once per exercise per session) and `weight_up`.
- Copy down (Ofek, 2026-11-28): after weight or reps are typed in a set, a button ("↓ העתקה לסטים הבאים: 8 חזרות") copies only what was typed in that set (weight, reps or both, never an empty value) to every set below it, including sets already marked ✓ (their ✓ stays). Sets above it don't change (a lighter warm-up set, say). Nothing is copied without the tap. The button shows only while a set below differs, and goes away after the copy or on moving to another exercise.
- A personal record means a heavier weight than ever before, or the same top weight for more reps (no weight: more reps). The first time an exercise is logged sets no record.
- Coach notes are one-way: only the admin writes them, on someone else's log. Trainees don't reply in the app.
- Workouts have a `kind`. `strength` (the default; a missing kind means strength) logs sets. `activity` (e.g. Pilates machines) has no exercises and logs `effort` (RPE 1–10) plus `durationMin`. Every new workout, strength or activity, asks for `effort` (1–10, required) on its summary screen; strength logs from before that have none, and the log editor lets it be added.
- Runs and pain (Ofek, 2026-12-11, PSY-126): a workout template can ask for distance (`tracksDistance`, activity workouts only: "עם מרחק") and for pain (`tracksPain`, any workout: "מעקב כאב"). The summary then asks for distance in km, and for pain during and after (0–10, optional; tap again to clear). Pace is computed from minutes ÷ km and never stored. The log copies the flags, so a later change to the template doesn't change old logs. Next-day swelling (0–3: אין / קלה / בינונית / חזקה) is asked on the planner, to the trainee themself only, for logs from the last 2 days with pain tracked and no answer yet (`swelling_set`). History shows the fields and the log editor edits them. No rules change was needed: `trainees/{uid}/**` has no field validation.
- Nutrition is a meal plan per day with check-off, not a calorie counter. Meals are free text, and both the trainee and the admin can edit them. The planner's day view shows workouts and meals together.
- Meal photos (Ofek, 2026-09-28): one photo per meal, added by the trainee or the admin, and it can stand in for the text. A photo on a meal for today or earlier marks it eaten (people photograph what they eat); a future meal's photo marks nothing. Removing a photo leaves the eaten mark as it is.
  - Stored in Firestore as a ~100 KB data URL, not in Firebase Storage, which needs the paid Blaze plan. The rules already cover everything under `trainees/{uid}`, so no rules change was needed. Photos count toward Firestore's free 1 GiB of storage, which is shared with ACL-Tracker and holds thousands of them. If it ever fills up, move photos to Storage (with Ofek's OK on the cost) or clear old ones.
- Exercises are free text, backed by a built-in library (`src/exerciseLibrary.js`, a code file edited by Claude, with no Firestore and no UI to add entries). The editor and "החלפת תרגיל" suggest the trainee's own names first, then the library's (`<datalist>`). A name that matches one ignoring case and spaces is saved with the existing spelling.
- Exercise demos: the animation comes first, and YouTube is only the fallback, because YouTube opens with ads.
  - `demo` is an ExerciseDB V1 exercise id. "▶ הדגמה" shows its 3D GIF (`static.exercisedb.dev/media/{id}.gif`, 180px) inside the workout, with the required "אנימציה: AscendAPI" credit. Only a plain id is accepted (`isDemoId`), so no arbitrary URL is ever loaded.
  - With no demo, or when the GIF fails to load, "▶ סרטון" opens YouTube: the `video` link if one is set (http(s) only, cleaned by `cleanVideoLink`), otherwise a search by name (`videoUrl` in `session.js`). A swapped exercise loses both and searches its new name.
  - The ExerciseDB free tier is for non-commercial use only. The app is for friends and nobody pays (Ofek, 2026-09-26). If that ever changes, move to a paid plan or to free-exercise-db (Unlicense, two photos per exercise).
  - A library match (name or alias, ignoring case, spaces and ׳/') gets the library's demo when the workout is shown (`buildSession`, `swapExercise`), so existing workouts need no migration. A demo stored on the exercise wins.
  - When pushing a program, Claude uses library names so demos attach by themselves, and `push.mjs` flags exercises left without one. For anything new, Claude sets `demo` (find ids with `node scripts/demo.mjs "<keyword>"`, which matches names containing the text; then open the GIF to confirm it's the same variation). The free tier has no plain bodyweight squat or hip thrust, so those get a checked YouTube `video`. It sets `video` only to YouTube links it has actually verified. Never make up ids.
  - The editor keeps a stored `demo` and can remove it, and shows "יש אנימציית הדגמה מהמאגר" for library matches. It can't pick an arbitrary new one. To grow the library, add a checked line to `src/exerciseLibrary.js`.
- All UI copy is in Hebrew. Use gender-neutral plural imperatives ("נסו שוב").
- Usage logging (Ofek, 2026-11-28): log as much of how the app is used as possible, to learn what to improve. It's stored in our own Firestore, with no analytics vendor, and never holds typed text (meals, notes, coach notes): events carry ids to join with the data instead. Ofek tells the trainees himself, so there's no notice in the app. Analysis is `scripts/events.mjs` (below): a report for Claude to read, plus CSV for Tableau. An in-app admin screen may come later.
  - A new feature needs nothing for taps, screens and errors. A new write in `data.js` goes through `trackWrite` with a readable event name (`meal_eaten`, not `updateMeal`). A button whose label holds typed text gets a fixed label with `data-track="…"`, plus `data-track-detail` for an id (the meal photo, the history row). The same goes for labels that change with each item (the week strip's days).
  - Size: ~200 bytes an event and ~100–250 events per active user a day, so tens of MB a year in the free 1 GiB shared with photos and ACL-Tracker. If it gets tight: exempt `events` from indexing in the Firestore console, or delete old sessions (both with Ofek's OK).

## Working on trainee data from Claude Code (scripts/)
Ofek manages trainees from chat (text, a photo or a PDF of a program), and Claude reads and writes their data directly (no import UI):
1. One-time setup: Ofek runs `node scripts/login.mjs ofekivri8@gmail.com` himself and types his password. The password is never seen or stored. The refresh token is saved to `~/.config/gymandmeal/credentials.json` (0600, outside git).
2. Read: `node scripts/show.mjs` lists trainees. `node scripts/show.mjs <trainee> [from] [to]` prints the workout library plus the plan, logs (every set, effort) and meals in the range (default: this week), each with its `[id]`. Add `--json` for raw docs.
3. Write: Claude writes a spec JSON to the scratchpad (format at the top of `scripts/push.mjs`: add workouts/plan/meals, `update` and `delete` by id), runs `node scripts/push.mjs spec.json --dry-run`, shows Ofek the summary, and then runs it for real.
4. Deletes: always show the dry run and get Ofek's explicit OK first. The script refuses to delete without `--delete`. Deleting a workout also removes its not-done plan items from today on. Deleting a log works like History (its plan item goes back to "not done", or is removed if unplanned).
5. Writes go through the Firestore REST API as the admin user, so the normal rules apply. Every update/delete id is checked before anything is written, and updates and deletes go in one atomic commit. Workouts are matched by name (updated if they exist). Plan items and meals are skipped if they're already there. Renaming a workout also renames its upcoming plan items. A done plan item can't be moved.
Never commit the credentials file or print tokens.

Usage logs: `node scripts/events.mjs [from] [to]` prints a usage report for everyone (default: the last 7 days): people (active days, sessions, time in the app, devices), screens, workout and meal funnels, taps by screen, friction (errors shown, failed or slow saves, app and console errors, failed loads), speed and devices. `--who <trainee>` narrows it to one person, `--csv [--out dir]` also writes events and sessions CSV for Tableau (default `~/Downloads`), and `--json` prints the flat events. Dev builds are left out unless `--dev`. When Ofek asks how the app is used, run it and answer with findings and what to improve, in Hebrew. The report's logic is in `scripts/usage.mjs`.

A one-time message after the next workout (e.g. "well done on your first workout"): write `afterWorkoutMessage` (text, no signature), `afterWorkoutMessageFrom` ("אופק") and `afterWorkoutMessageShownAt: null` on `trainees/{uid}` with `openTrainee` + `updateDoc` from `scripts/lib.mjs`. The text is personal, so it lives only in that trainee's doc, never in the code.

## Claude.ai connector (PSY-127)
A remote MCP server, so Claude (claude.ai, desktop, mobile) reads and writes Ofek's own training data. URL: `https://gy-mandmeal.vercel.app/mcp`, added in Claude as a custom connector with OAuth and automatic registration (DCR).
- No Firestore admin key (Ofek, 2026-12-11). Every call runs as the user's own Firebase account under the existing rules: the consent page (`/oauth.html`) signs in with Firebase, and `/oauth/approve` seals the user's Firebase refresh token into the code. Access and refresh tokens are sealed too (AES-256-GCM, `api/_lib/seal.js`), so nothing is stored server-side.
- Own data only: every path is built from the token's uid (`api/_lib/tools.js`). The rules alone would let the admin reach every trainee, so this limit lives in the code. The tools take no trainee argument.
- Security: DCR registers only Claude's redirect URI (`https://claude.ai/api/mcp/auth_callback`); the client_id is signed. PKCE S256 is required. Only verified emails in `MCP_ALLOWED_EMAILS` can approve. `/oauth/approve` accepts same-origin requests only. A code works once (the grant goes pending → active).
- Grants: `trainees/{uid}/mcpGrants/{id}`. Every MCP call checks that the grant is active, so **deleting the doc disconnects Claude at once** (Firestore console, or ask Claude Code). Each refresh rotates `refreshNonce`, so an old refresh token stops working. Rotating `MCP_TOKEN_KEY` disconnects everyone.
- Vercel env: `MCP_TOKEN_KEY` (secret, 32 random bytes in base64, set by Ofek: `openssl rand -base64 32`), `MCP_ALLOWED_EMAILS` (comma-separated), plus the existing `VITE_FIREBASE_API_KEY` / `VITE_FIREBASE_PROJECT_ID`. Without the key the connector fails closed and the app is unaffected.
- Tools: `get_training` (library, plan, logs in a range; default this week), `log_workout` (like finishing a workout: the log and its plan item in one commit; strength sets, or minutes/distance for an activity; pain), `add_to_plan`, `set_swelling`. Dates are Israel time. Docs written here carry `source: 'claude'`. The workout must exist in the library: Claude doesn't create or edit workouts.
- Endpoints (`vercel.json` rewrites): `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register|authorize|approve|token`, `/mcp` (Streamable HTTP, stateless, JSON responses). The service worker leaves all of them alone.
- Testing: call the handlers directly (`handle` in `api/oauth.js`, `POST` in `api/mcp.js`) with `Request` objects, against the emulators (`FIREBASE_AUTH_EMULATOR_HOST`, `FIRESTORE_EMULATOR_HOST`) with ACL-Tracker's rules. After a deploy, `curl https://gy-mandmeal.vercel.app/.well-known/oauth-authorization-server` should return the metadata.

## Service worker rollback
If `sw.js` ever misbehaves, replace its contents with the following and deploy. Phones pick it up on the next open:
```js
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
})()));
```
Bump `CACHE` in `sw.js` only if the caching strategy changes. Hashed assets never need it.

## Gotchas
- Deleting a user in Firebase Authentication leaves their `trainees/{uid}` doc, so they stay in the overview. Delete the doc in the Firestore console too (that removes its subcollections).
- macOS is case-insensitive: never name a helper `foo.js` next to a component `Foo.jsx` (`./Foo` resolves to the .js file).
- Opening the app must not wait for the network. The first screen comes from Firestore's on-device cache, which listeners show at once. `getDoc` waits for the server while online, and with a weak signal Firestore takes ~10 s to give up, so never await a server read before the first screen.
- Never read `events` in the app (no listener, no fetch): they're for analysis only, and reading them would eat the free read quota.
- The emulator harness can't test an offline reload: `vite preview` answers with `Vary: Origin`, so the service worker's cache misses the module scripts and the page stays on "טוען…" (with or without the usage log). Test offline without a reload, or reload once back online.
- The service worker caches any page it navigates to as the app's offline page. Anything that isn't the app (`/oauth.html`, `/api`, `/mcp`, `/.well-known`) must stay in its pass-through list, or it would replace the app offline.
- Load nothing from another site in `index.html` (a Google Fonts stylesheet, say). A stylesheet holds up the app's code until it arrives, even when the page itself comes from the cache: with Google's font server answering after 15 s, the app took 18 s to start instead of 3.

## Workflow
Push directly to `main`; Vercel auto-deploys. Ask before touching `.env*`, secrets, or Firestore rules.
