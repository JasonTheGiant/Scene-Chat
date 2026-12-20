# Onboarding: working plan

Status: built on branch `onboarding` (2026-12-17), not live. This is the working plan; once live it is condensed into a design note like the others. See "Build state" at the end.

## Decided (owner, 2026-12-17)

| Question | Answer |
|---|---|
| First launch | A **setup checklist** card on Home: each step says whether it is done and has one button that fixes it; steps can be done in any order; it stays until every required step is done or it is dismissed. |
| Pictures route | **Lab only**: the button has the lab set up pictures (a model and a picture workflow for it); the app has no picture graph of its own, so there are no files to pick by hand first. |
| First visit to a feature | A **one-time hint card** at the top of the view: what it is, what to try first, "Got it". Marked as seen on the server, so once across devices; resettable. |
| Audience | **Asked, not assumed**: a pop-up at the first start (below). The default, for a skipped pop-up, is "knows character chat, new to models": plain words first, the term second, mechanics under Advanced. |
| The pop-up | **Two short questions**, one about character chat and one about models. They are separate skills. |
| What the answers change | All four: how much the text explains, which pictures route leads, whether hint cards show, and when the optional checklist steps appear. |

## The first-launch pop-up

The first thing a new owner sees (not shown when `existing`). Two questions on one card, each a row of buttons:

1. **Character chat**: *Have you used character-chat apps before?* → **New to it** · **I have**
2. **Models**: *How well do you know picture models and ComfyUI?* → **New to it** · **A little** · **I run ComfyUI and know my model files**

Plus **Skip**, which counts as *I have* + *New to it*. The answers are kept in the first-times record (`OnboardingState.experience: { chat, models, at }`), so every device agrees, and can be changed later (Settings, with the reset: open question 5).

What each answer steers:

| | Follows | New | Experienced |
|---|---|---|---|
| How much the text explains | each card follows its own axis | a plain paragraph, the term in brackets | one line, the term itself |
| Pictures step's main button | models | Have the lab set up pictures | Pick the files (the lab is the link) |
| Hint cards | chat-side cards (Chat, Character page) follow *chat*; model-side cards (Lab, Models, Rules, Styles, private, alternates) follow *models* | shown | not shown; a "?" in the view opens the same card |
*A little* behaves like *New to it* for text depth and hints. (The optional checklist steps it once steered became hints: see "Answered".)

Order at the first start: pop-up → Home with the checklist. The pop-up's answer is what opens Settings on Keys (or not; open question 4), instead of today's unexplained auto-open.

## What exists

- `shared/onboarding.ts` + `server/onboarding.ts`: the first-times record in `library/onboarding.json`, sent to every page (`onboarding:update`).
  - `seen: Record<name, time>`: built, **unused**. The hint cards and the checklist's dismissal use it.
  - first-time questions (`FIRST_TIMES`, `fire`, `answer`, `components/FirstTime.tsx`): `lab.goOn`, `models.picked`. These stay as they are: they are for things the app *did by itself*, which is a different job from a hint.
  - `existing`: true when the record began on an app already in use. The checklist and the hints are not shown to an existing owner (a reset shows them again).
  - `reset(id?)`: built; no UI yet.
- Today's first start: no key → Settings opens on *Accounts & connections* (`store.ts` ~405), with no word on why; writer and director picked (`server/firstpick.ts`); Home's empty state offers Import / Generate / Create; the first picture is refused by `comfy.builtInFiles` with a line naming what is missing; video and voice stay off until the lab adopts workflows.

## The checklist

One card at the top of Home. A step whose check passes shows a tick and folds away; the card goes when every required step is done, or on "Hide this" (`seen['setup.hidden']`). A small "Setup" entry somewhere (Settings foot?) brings it back.

| Step | Required | Done when | The button |
|---|---|---|---|
| Connect a text service | yes | `keys:status` has an OpenRouter key, or `settings.local.url` is set | Settings → Accounts & connections |
| Reach ComfyUI | yes | `comfy:status` answers | start ComfyUI (the sidebar's power action) or Settings → Accounts & connections → ComfyUI |
| Writer and director | yes | both `openrouter.writerModel` and `directorModel` set (normally done by firstpick) | Settings → Story models |
| Pictures | yes | `comfy.workflow` set, or `comfy.unet` + `clip` + `vae` all set | **Have the lab set up pictures** (main) · *pick the files yourself* (link → Settings → Pictures) |
| A first character | yes | at least one character | the three empty-state buttons |

Only required steps (owner's answer 3): the persona, video, voice and phone are left to hint cards and guides.

The checks are all reads of state the server already keeps: one `onboarding:setup` call can return the list with each step's state, so the card has no logic of its own and the phone sees the same thing.

## Hint cards (first build: which views?)

A card per view, shown the first time the view opens, one short paragraph plus "what to try first". Candidates:

| View | What the card would say, in substance |
|---|---|
| Chat | the three send buttons (text / picture / video), Direct, the scene panel, variants |
| Character page | the card fields, the reference pictures, the per-character persona |
| Lab | what the lab is for (finding, testing, setting up models), that its turns cost money, how to ask it |
| Models | everything installed, with your marks |
| Rules | ground rules → rule blocks → tags and rulesets; nothing is set until you write it |
| Styles | a style = a picture model, a video model and its rules; pick one per chat |
| Settings → Public & private | what the screen does with the answer, and that unset means nothing is rated |
| Alternates | what an alternate routes (pictures and videos, not the text) |

The name of each is `hint.<view>` in `seen`.

## Answered (owner, 2026-12-17, second round)

1. **The lab's buttons** (pictures, video) open a new lab session with the goal **typed into its message box**; the owner sends it. Nothing is spent until they do.
2. **Hint cards: every view** in the table, in the first build.
3. **Optional steps are hints**, not checklist rows: the checklist holds only the required steps. The persona, video, voice and phone are introduced by the hint cards of the views they live in (and by the guides below). The "optional steps" row of the pop-up's table therefore goes: the models answer no longer changes the checklist.
4. **After the pop-up, Settings opens on Keys** when no text service is connected, with a line at its top saying why.
5. **One "Reset hints"** button in Settings: forgets every `hint.*` mark (and the checklist's hidden mark); first-time questions and the pop-up's answers stay.
6. **The pop-up's wording and the middle answer** stand as written.

## Guides for what Scene Chat does not install

The owner wants instructions for everything a user sets up outside the app. Candidates, each with where it is linked from:

| Guide | Linked from |
|---|---|
| Install Node.js | README only (before the app runs there is nowhere else) |
| Install ComfyUI (Comfy Desktop, or a plain install) and keep it current; where model files go | checklist: Reach ComfyUI · Settings → Accounts & connections |
| Get an OpenRouter key: account, credits, a key with a spending limit, privacy settings that can hide models | checklist: Connect a text service · Settings → Accounts & connections |
| A local model server instead (Ollama, LM Studio); the lab can set up Ollama | same places, as the alternative |
| Get an ElevenLabs key | Settings → Voice & sound |
| Get a Civitai token (for the lab's downloads) | Settings → Lab |
| Open Scene Chat on a phone at home: Windows' "private network" prompt, the QR code, the access key | Settings → Phone & other devices |
| Notifications on a phone: the certificate install, per Android and iPhone (today in the README) | Settings → Notifications |
| Reach Scene Chat away from home with Tailscale (the app's certificate already covers Tailscale's 100.64.0.0/10 addresses, `server/tls.ts`) | Settings → Phone & other devices |
| Start Scene Chat with Windows (the boot task) | Settings → Accounts & connections → ComfyUI, or its own spot |

Guides name no model (`docs/recommendations.md` stays the one place for that) and hold no one's PC.

How they are made (owner, 2026-12-17):
- **One source**: each guide is a Markdown file in `docs/guides/`. The app shows it in a guide panel (opened from the checklist, Settings and hint cards), and GitHub shows the same file. The README links to them, and the phone-certificate steps move out of the README into their guide.
- **Steps + official link**: short numbered steps in plain words, a link to the service's own help page for the details, and a "Checked on <date>" line. No screenshots of other sites.
- **One guide, extra detail folded**: the short steps first, "More detail" sections folded underneath (`<details>` on GitHub). They start unfolded for an owner who answered *New to it* on the matching axis.

To build: a small Markdown viewer in the app (no library for it is in the project yet), served from the repo's `docs/guides/` by the server, with links between guides and into Settings sections.

## Building and previewing

UI is built on the scratch copy with made-up data and shown as screenshots (the owner's own install is `existing`, so it never sees the card unless reset). The checks are tested on a scratch data folder in each state (no key, no ComfyUI, files set, workflow set, etc.).

## Build state (2026-12-17)

Built on branch `onboarding`, checked on a scratch server with stand-in services (screenshots), `scripts/onboardingtest.mts` (all pass) and `scripts/firstpicktest.ts` (still passes). Not live.

| Piece | Where |
|---|---|
| The questions of the first start | `components/ExperienceDialog.tsx`; answers in the first-times record (`onboarding:experience`); changed in Settings → Help & guides |
| The setup checklist | `components/SetupChecklist.tsx` on Home; its steps are `setupSteps` in `shared/onboarding.ts`, read from the page's own state (no new server call) |
| Hint cards | `components/Hint.tsx` (card and its "?"), text in `shared/hints.ts` (21 cards); placed in every view and Settings section (Public & private's card has "Ask the lab"), plus "alternates" (Rules) |
| Guides | `docs/guides/*.md` (10 and an index), served by `guides:get`, shown by `components/GuideViewer.tsx` on the app's own Markdown reader (`markdown.ts`: `guideParts` for folds; `parseInline` takes which links to allow, the lab's default unchanged) |
| Settings | a new section, Help & guides (`settings/HelpSection.tsx`): the guides, the two answers, Reset hints; a line at the top of Accounts & connections when it opened by itself |

Decided while building (small calls, for the owner to look over):
- **Bug fixed:** the first-times record began only when something first read it, after firstpick had already written the settings, so a new install counted as an existing one and would never have been onboarded. The record now begins first thing at the start (`index.ts` main).
- **One card at a time:** a card about part of a page (`after` in `shared/hints.ts`: private after Story models, alternates after Rules) waits until its page's card is seen.
- While the checklist shows, Home's "No characters yet" block is left out (the checklist's last step has the same buttons).
- The lab's card sits inside its scrolling list; the others sit under their view's header.
- Stale words fixed on the way: Home's subtitle no longer promises pictures and voice before they are set up; the Styles view named Settings sections that do not exist ("Settings, Chat", "Settings, Images"); Pictures → Advanced said the app ships with values for its default model.

Found while building, not changed (for the owner):
- **The lab has no orchestrator model at first start**, so "Have the lab set up pictures" lands on the lab's "Choose the model that runs the lab" notice. An automatic first pick like the writer's would need a model with tool calling (and image input for judging renders): a design call.
- **The boot task starts Scene Chat in live mode** (Vite on 5173, the engineer's switches, the audit API): questionable for a published app.
- `scripts/boot-task.ps1 -Remove` puts back a Startup shortcut, so Scene Chat still starts at sign-in.
- The Civitai token is saved by Settings' Save button; the other keys by their own Save.
- ~~"What you count as private" is three levels deep under a heading a newcomer will not recognise.~~ Done 2026-12-17: Settings → Public & private, and a lab starter (private_get / private_set).
- The README's regenerate description is out of date (the app shows a "Make again" checklist and "Direct…").
- Ground rules are written by the lab only (Settings → Writing → Write ground rules opens a read-only block).

## The landing page (2026-12-17, branch `onboarding`, not live yet)

The owner asked for a first-launch page before the questions: fun, few words, small animations. Two pages (`components/Welcome.tsx`, styles under "The landing page" in `styles.css`), shown to a new owner who has neither seen it (`seen.welcome`) nor answered the questions (`showsWelcome`); the questions wait for it. Reopened from Settings → Help & guides → How Scene Chat works.

1. **Every reply has a crew:** You → Writer → Director → Prompter (the caption writer; optional) → ComfyUI, each a card with a drawn, looping animation, lit in turn.
2. **The lab: a workshop for models:** You → the lab → the models (ComfyUI, test pictures judged) → the engineer (a ticket when the app itself must change).

3. **Public or private: you decide** (`components/ScreenDemo.tsx`, owner's design): an eye in a squircle, the content, with four readers around it: the lab and the story models (not moderated: always sent what they need), a moderated lab model and the engineer (both in police hats: handed only what is public, docs/screen.md). Pressing the eye makes it private: it closes and greys, and the two in hats go dark ("Withheld").

Animations are CSS on inline SVG, off under "reduce motion"; on a phone the cards stack and the buttons stay at the bottom.

The lab's first pick (live since 2026-12-17 18:22): with no orchestrator set, the start takes the first model of OpenRouter's programming list that calls tools, one that also reads pictures first, and asks once (`lab.picked`).
