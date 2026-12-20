# The shot library

On a turn sent with video the director first chooses the kind of moment it films: a conversation on the spot, someone walking up, a camera that travels with someone, a shot the player asked for. Each kind of shot is a card that says, for every step after it, what that kind of moment needs: the first picture, how what happens is told, what the camera does, and what a pass looks like. The app has no shot of its own. A kind of shot is a tag of the ruleset library and its wording is in rulesets, and the lab writes both. `docs/architecture.md`, "The kind of shot", has the detail of each piece.

No story content belongs here or in the test scenes: turns are named by what they test.

## Why

- **Each kind of moment needs the same four things**: a particular first picture, a particular way of telling what happens, words for the video model in use, and a check. Without a place for them, each fix became paragraphs in three places.
- **Fixes collide.** "The camera holds still" fixes one kind of moment and breaks another, and nothing said who owns that decision. A rule for one kind of moment leaked into its neighbour within hours. An explicit choice between cards stops that.
- **Position beats wording.** The director answers everything in one reply from one long set of rules. A rule that was present was ignored until its decision moved to the front of the answer. The shot is the first thing the director answers.
- **The first frame decides most of the video**, so the shot is chosen before the picture is staged.

Who owns what:

| Layer | Owns | Never does |
| --- | --- | --- |
| Story writer | what happens and what is said | decide how it is filmed |
| Director | the shot, the staging, the camera, the timing | word anything for one video model |
| Kind of shot | what that kind of moment needs at each step, and what a pass looks like | name a model |
| Model pack | how its model is told each decision (the shot's video part worded for it) | decide the camera or the staging |
| Lab | the shots' wording, the packs' wording, running the tests | change what the code decides |

## A kind of shot

The blank card (`src/shared/shots.ts` `SHOT_TEMPLATE`) lists every field, where it is kept and what the app does with it. The Rules page shows it, and so does the lab's `shot_cards`.

- **On the tag** (`RuleTag.shot`, the third kind of tag beside always-on and conditional; alternates are a fourth): `name` (the word the director answers, kept with every turn, so not changed afterwards), `about`, `when` (the line the director chooses by), and under `shot` a `title`, the `camera` (`still`, `moves` or `asked`), a `move` that stands in when the director says none, `directed` (offered only on a turn whose player said how its video is made), `alternate` (offered only while the library has that alternate: a shot made for its pictures), and `pass`.
- **In the rulesets of the shot**, three parts word the director's staging (`SHOT_PARTS`): `picture` (where the picture's instant lies and what it shows), `account` (how what happens is told) and `camera` (how the move is said). The director reads them before it has judged any conditional tag, so they go by the shot and the chat's always-on tags only (`shotCards` in `shared/rulesets.ts`). A ruleset of a shot with a conditional tag cannot hold them (`writePart` refuses in words), and a ruleset is of one shot at most. A kind of moment whose staging must differ is a shot of its own.
- **After the director** the chosen shot is one of the turn's tags (`turnTags`), so its rulesets are open for the later steps like any tag's: the `video` part (worded per video pack, `videoFor`: this is where wording for one video model goes), the `line` part, and what the turn is made with (`uses`, add-ons only; see `docs/rule-isolation.md`).
- **Before the director** the `writer` part tells the story's writer what a reply filmed as this shot has happen (below).
- **Offered** (`src/server/shots.ts` `offered`; `prompts.ts` `shotCardsFor`): a shot is offered once a ruleset gives it a picture part, a `directed` one only on a directed turn, one with an `alternate` only while that alternate exists.
- **The camera is held to the shot** (`shotCamera`, called in `pipeline.ts`): `still` stands whatever the director wrote after it; `moves` is one move, said in `image.camera` (the tag's `move` when none was); `asked` is what the player asked of the camera.
- `{user}` in a text stands for the player's character, `{account}` for the key the director tells what happens under.

A model pack carries the shot's video part worded for its model and the tag as it is defined, not the shot's staging texts: on another machine that wording applies only where the shot exists.

## How the director chooses

The director answers `image.shot` first, then `image.camera`, then the staging. Its rules on the picture's instant are built from the shots it is offered (`shotRules`, `shotCameraRule`) and its schema lists their names. The direction keeps the shot's name and title (`image.shot`, `image.shotName`). A video from a first picture to a last one is asked for no shot; a video directed from its picture keeps the camera rule ("What the camera does" in `docs/architecture.md`). An `@expect` line can name a shot (`shot=<name>`). A library with no shots directs video turns without one.

## The writer hears of the shots

The reply is written before the director chooses, and the director films what the reply has happen: where the two disagree (a walk and then what is done on arriving, a line said by someone whose face the shot does not show) it follows the reply. Wording in the shot moves that only part of the way, so the shot is settled before the reply is written:

- On a turn sent with video the writer is given every shot offered, each with its name in square brackets, its title, its description and its `writer` text (`shotReplyRules`, under HOW THIS REPLY WILL BE FILMED), and is told that the reply is filmed as exactly one of them, whole.
- A reply planned first (`replyPlanMessages`) is given the same; its plan names the shot in its first line ("Filmed as: ") by the bracketed name (titles can share their first word) and starts inside that shot: people who are under way in it are under way from the plan's first line.
- **The planned shot binds** (`plannedShot`, `shotCardsFor` with the plan): the director is given that shot alone, is not asked to choose, and is told that the video films the part of the reply that is that kind of moment, so a reply that first answers what came before is not filmed as that. The director chooses by itself only when there is no plan or the plan names no shot.
- A reply rewritten by hand loses its plan (`editMessage`).
- The writer hears nothing of shots until one shot has a `writer` part.

Nothing checks afterwards that the director kept to the plan's shot: it is told, not held.

## The starter set and the lab's tools

A library is given its kinds of shot once (`RulesetLibrary.starters`, `rulesets.ts` `withShots`): the starter set (`src/server/shotstarter.ts`: "On the spot", "Arrival", "Travel", "As you directed"), or what an older store of shots (`shots.json`) held. From then on they are the lab's to rewrite, remove and add to, and a library whose shots were all removed has none.

The orchestrator makes a shot's tag with `shot_tag` (a tool of its own: when the shot's fields stood beside those of other tags on `ruleset_tag`, calls arrived without the description and the condition; a call that lacks a needed field is refused once, naming every field that did not arrive and those that did) and writes its wording with `ruleset_create` and `ruleset_write`. `shot_cards` shows the shots as the director is given them, with the blank card and the guide `shots`. A chat cannot have a shot as one of its tags.

Where shots show: a reply's direction details (Shot, Camera), the turn flow, and the Rules page under "Kinds of story, moment and shot" (each shot with its test videos, the blank card, their rulesets among the others; `shots:list`, also in the audit API behind the screen).

## The test scenes

The regression set: made-up scenes, each one message sent with video to a made-up character (a potter in her studio: a workroom with a wheel, a long table, a door onto a yard, a path to a kiln shed), with what must hold of the direction and of the video. It is run before and after a change to the director's rules, to a shot or to a pack's wording. The scenes are in `scripts/shotscenes.json`, whose `about` describes each field; the checks are `src/lab/shotchecks.ts` `checkScene`.

| Scene | Shot | What it sends | Checked of the direction | Checked of the video |
| --- | --- | --- | --- | --- |
| `still-talk` | spot | sits down across the table and asks a question | camera still | the place holds |
| `still-action` | spot | asks to be shown a bowl from the shelf behind her | camera still | the place holds |
| `still-little-said` | spot | says he will just watch her work | camera still | the place holds |
| `still-handover` | spot | holds a cracked mug out to her | camera still | the place holds |
| `arrival-yard` | arrival | waits at the far end of the yard as she comes out | camera still; the picture has her at a distance | the place holds |
| `arrival-room` | arrival | calls her over from the far end of the table | camera still | the place holds |
| `travel-lead` | travel-lead | walks backwards ahead of her across the yard | camera moves; she walks toward the camera | the place moves; a walking pace |
| `travel-lead-handshake` | travel-lead | a handshake, then leads her down a narrow passage | as `travel-lead` | as `travel-lead` |
| `travel-follow-her` | travel-follow | follows a few steps behind her | camera moves; no arrival | the place moves; a walking pace; no spoken line |
| `travel-beside` | travel-beside | walks beside her across the yard | camera moves; no arrival | the place moves |
| `edge-fetch` | spot | stays seated while she fetches something | camera still | the place holds |
| `edge-door` | spot | stops behind her at a closed door | camera still | the place holds |
| `directed-push-in` | directed | the talk scene, with a direction for a slow push-in | the shot is "directed"; camera moves | by eye only |

The travel scenes are for shots the lab wrote into a library (`travel-lead`, `travel-follow`, `travel-beside`); the starter set has one "Travel". Each scene also has a line for the eye (`eye`): what a person has to see on the frame sheet because no number says it (whether someone keeps their size in the frame, whether steps hop, whether a shot reads as stages).

**The place measure** (`backgroundOf`): six frames of the video, 48 by 48, grey; on a ring of ten blocks along the top and the sides, the difference between the first frame and the last, and the median of the ten. At `BACKGROUND_MOVES` (20) or more the place moves. Calibrated on twelve renders: videos whose place held measured 1.3 to 11.4, videos with a camera that travelled with someone 37.6 to 61.9. It shows that the surroundings changed, not that the camera moved: a camera that pulls straight back in a symmetrical room measures like a still one, and someone who walks up close or a hand that reaches in can make a still camera read as moving. A camera that holds while someone walks away measures as holding, which can read fine. Treat it as a hint for where to look.

**The step measure** (`gaitOf`): the body's rise and fall in the middle strip of every frame, once a step. Walks that read well measured 1.0 to 1.7 steps a second with a bounce of 0.3 to 0.9% of the frame's height; a light jog measured 2.7 steps a second with a bounce of 2.4%; a slow-motion feel measured 0.4. A scene with `video.pace` "walk" fails when either half of the clip is above `PACE_JOGS` (2.2 steps a second). A side view counts too few steps and is not checked; the bounce grows with a closer framing and is reported, not judged.

## Running the set

```
node scripts/shotset.mjs --chat <the test chat> --message <its opening message> --out <a folder outside the repository> --ffmpeg <path to ffmpeg>
```

- It talks to the running app through the audit API. Each scene is one real turn sent with video in a branch of the test chat (the user's text accounts and graphics card, about two minutes a scene, one at a time). The branch is deleted when its result has been collected (`--keep` keeps it).
- `--label <name>` also hands the run to the app when it ends; `--publish <folder of an earlier run> --label <name>` hands over a run made before. `--only id,id` runs some scenes. `--measure <video> … --ffmpeg <path>` only measures. Without `--ffmpeg` nothing is measured of the video and no frame sheet is made.
- Per scene it saves `result.json` (the direction, the checks), the picture, the video and `sheet.jpg` (twelve frames). A text the screen withholds counts as "not checked", never as a pass.

**Test videos in the app.** A run handed over (`PUT /api/upload/shottest`) is kept under `shottests/` in the data folder (`src/server/shottests.ts`): the runner goes through the server because the server is what writes its data folder. The Rules page shows each shot's newest video per scene, with what was sent, what to look for, what the checks said, and Pass and Fail buttons for the user's own verdict (`shots:tests`, `shots:judge`); earlier runs fold away underneath.

### From the lab, as a saved trial

The set is also a saved trial of the lab (`docs/trial-tool.md`): `trial_save {"trial": {"shotScenes": {"chat": "<the test chat>", "message": "<its opening message>"}}, "name": "shot-regression"}` once, then `trial_run {"name": "shot-regression"}` for the set as it is, or with `changes` (a ruleset part, a rule block, a model) to run the set against a change in one trial (`src/lab/shotrun.ts`). Each scene is a base: its message (and its own direction) played as one turn sent with video on a copy of the test chat the trial holds in memory, so no branch is made. It is checked by the same module as `shotset.mjs`, its frames read from ComfyUI as every lab measure reads them (no ffmpeg), and handed to the Rules page as a run; the frame sheet is twelve of ComfyUI's small frames, saved as `sheet.png`. The same set can be a model pack's regression set (`docs/rule-isolation.md`).

**Reading a run.** Pass or fail, not a scale: a near miss is a fail, steps that hop fail, and a shot that reads as "now talking, now walking" fails. Replies are written anew on every run, so a scene can pass or fail by chance: a fail is run again before it is believed, and a scene is best run three times before a change is called safe. The checks by rule do not see timing: a speeded-up stretch, a jump cut or a voice that is not the speaker's shows only on the video, not in twelve still frames.

## What the tests have shown

These are lessons for writing shots, found on one set of models; a new video model may differ.

- **Each kind of travel needs its own shot.** One "travel" shot worked only for a camera backing away ahead of someone who faces it; following from behind and walking side by side failed until each was a shot with its own picture, account and camera example. Examples in a shot steer harder than its rules: a follow shot copied the lead shot's camera sentence.
- **Where two shots are near each other, the `when` lines must say what tells them apart**, and a scene must run more than once before its choice of shot means anything. Which travel shot fits is the reply's reading of who goes first.
- **The account starts from what the picture shows.** Nothing is done in it that the picture shows as already done (a door opened that the picture shows open gives a jump cut).
- **An account that asks for more than fits the clip at a natural pace** makes the video model speed up or cut to another place. Staging the picture on the last steps before the place helps; a reply that ends at a door is a still moment at the door, not a travel shot. An arrival at the end is fine where it fits.
- **The picture of a travelling shot is the travel already under way**; what is done on the spot before setting off is over. A first picture of someone standing gives "talk, then run, then stop".
- **The account says which way people go in the frame.** "Turns and follows" is played as turning the back to the camera. A travel that leads toward the camera cannot end at something behind the traveller.
- **A prompt that both fixes the camera and moves it** gives a camera that pulls away from someone who cannot keep up. A model's wording must not hold the camera still for every video.
- **What the planner and the writer read of a shot is taken as content.** A word that tells shots apart must carry no pace, mood or effort ("hurries to keep pace" made every reply breathless and every walk a jog). Each travel shot says an easy walking pace and an ordinary voice unless the player's message has them hurry.
- **The pace of a video follows the video model's wording** (its pack's video texts) and the account's first sentence; a rushed voice also moves the body faster.
- **Speech needs a face.** The model these were found on moved a mouth that faces the camera in time with the line, but not one seen over the shoulder, and a line said with the back to the camera read as a narrator. So someone who speaks faces the camera, and a follow shot has no spoken line (a sound or a gesture at most).

## Limits and ideas not built

- **Likeness and place.** Every camera move and cut shows sides of a person and a place that the picture does not, where faces drift and each turn draws its place anew.
- **Rigidity.** A moment that fits no shot is pressed into the nearest; "As you directed" keeps free direction available.
- **Upkeep.** Each new video model needs every shot's video part worded and tested. A table per model of which shots pass, with only passing shots offered, is not built.
- **Short clips.** A choreography that does not fit the clip at a natural pace fails; shots have to be sized to the clip.
- Not built: a setting per chat for how adventurous the direction may be; a measure of a person's size in the frame and of timing (a jump or a burst); pack files carrying a shot's staging; a separate director step that only picks the shot, if one answer for the story's bookkeeping and the shot stays unreliable.
