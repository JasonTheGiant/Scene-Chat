# The trial tool: one batch call for any comparison

The lab's batch testing tool. Without it every variant of a test is its own tool call, each followed by an orchestrator step that reads the instructions, the tools and the whole conversation again; changed prompts are typed out twice, and equal seeds and prompts across variants rest on the orchestrator's discipline. A **trial** is one call: the orchestrator names a base, a few named changes and how to combine them; the app makes every variant, holds equal what has to be equal, measures the results and answers once, with one table. The tool knows nothing of what is tested: a four-way grid (a baseline, a word changed, another workflow, both) is one use of it.

`docs/architecture.md` has a section per part ("A trial: variants of a turn in one call" and the ones after it). Code comments name the parts by slice number: slice 1 is the core with the written stages, slice 2 pictures, slice 3 videos, saved workflows, sound and voice (all three are the sections from "The call" to "A blind trial"); slices 4 to 6 have sections of their own below.

## Words

- **Base**: what is made, from where and how far: a reply of a chat, a turn the session made, a prompt on its own, a saved workflow with its values, or a script of messages.
- **Change**: one edit of one input, with a short name, defined once in the call.
- **Variant**: a list of change names. The baseline has none.
- **Run**: one making of a variant. Every variant is made `repeats` times.
- **Stage**: a step of a turn, in order `reply`, `direction`, `caption`, `picture`, `motion_prompt`, `video`, `sound` (a `blocking` stage, between caption and picture, was removed with layout boxes on 2026-12-19); `voice` hangs off `reply` (`TURN_STAGES` in `src/shared/lab.ts`). A stage is **written** by a text model (reply, direction, caption, blocking when laid out again, motion_prompt, the sound prompt) or **rendered** by ComfyUI (picture, video, sound, voice).

## The call

```
trial {
  base      one of
            { chat, message? }        a reply of a chat ("last" when left out); the user's chats are read, never written
            { turn }                  a turn this session made (trn-003)
            { prompt, negative?, aspect? } a picture from a prompt on its own, on the app's picture workflow
            { workflow, values? }     a saved workflow with values for its placeholders (seed: the run's when left out)
            { script: { chat, message?, messages, send? } }   messages played as turns after a message of a chat
            { script: { character, messages, send? } }        the same in a new chat with a character, from its opening
                                      messages: [ "text" | { text, send?, guide?: { reply?, shot? } }, ... ] (1 to 8);
                                      send: "text" | "image" (default) | "video"; make is made on the last message's turn
  bases?    in place of base: [ { name?, <a base as above> }, ... ] (1 to 16); every variant is made on every base
  make      "reply" | "direction" | "caption" | "picture" | "motion_prompt" | "video" | "sound" | "voice"
  from?     a stage: the turn is made anew from this stage on, once per run, shared by every variant
            (default: nothing before the earliest change is made again)
  changes   [ change, ... ]          at least one (a saved trial may have none)
  variants? "each" (default: the baseline and each change alone) | "all" (every combination) | [ "word", "flow", "word+flow" ]
  baseline? false to leave the baseline out
  repeats?  1 to 5 (default 3)
  seed?     run r is on seed + r - 1 (default: random, and reported)
  rewrite?  [ stage, ... ]           written stages after a change that each variant writes for itself
  blind?    true: the user judges without knowing which is which
  showTexts? true: the card shows texts whole from the start
  planOnly? true: answer with the plan and its cost, make nothing
  of?       a kept trial of the session (trl-003): adds this call's changes to it, takes its base, make, from,
            repeats and seed, and reuses what it made
  label?, rating                     as on the other tools
}

change {
  name      a short word, unique in the call
  what      the input it changes (below)
  find, put for a text: words that must occur in it, and the words to put in their place
  text      for a text: the whole new text
  to        for a value: the new value
  values    for a value: several values, a variant each (a sweep, named like rate=30)
}
```

| Kind | `what` | Bears on |
| --- | --- | --- |
| Text | `message` (the user's message of the turn), `reply`, `caption`, `negative`, `motion_prompt`, `line`, `prompt` (a prompt base) | the first stage that reads it |
| Text | `rule:<block>` for a story block; `rule:<block>@<pack>` and `rule:<block>#<input>@<pack>` for a block worded for a model (one pack's own text for one input type, `docs/rule-isolation.md`); `ruleset:<tags joined by +>.<part>`; `ruleset:<tags>.video@<pack>`, `ruleset:<tags>.caption@<pack>` | every stage that reads that wording (a block's `steps`; a ruleset part's: `writer` reply, `director`/`picture`/`account`/`camera` direction, `caption` caption, `video`/`line` motion_prompt) |
| Value | `writer` | reply |
| Value | `director` | direction, motion_prompt |
| Value | `caption_model` (a model id; `none` or `director` for no caption writer of its own) | caption, motion_prompt (and direction when it changes whether there is a caption writer) |
| Value | `sent_as` | reply, direction, caption |
| Value | `quality` (`high` refused when `video.highLength` is off) | reply, direction, caption, motion_prompt, video |
| Value | `tags` | caption (with a caption writer of its own), motion_prompt, video |
| Value | `references` (`same`, `none`), `unet`, `loras`, `steps`, `cfg`, `sampler`, `scheduler`, `width`, `height`, `aspect`, `picture_workflow` | picture |
| Value | `shots`, `camera`, `happens` | motion_prompt |
| Value | `workflow`, `extend_workflow`, `fps`, `megapixels`, `frame_step`, `size_step` | video (the motion prompt stays the baseline's unless `rewrite` lists it) |
| Value | `seconds`, `parts`, `end_image` (an `img-` of the session) | motion_prompt, video |
| Value | `graph:<node id>.<input>` | the graph that runs: a workflow base's own; for a turn the video workflow's |
| Value | `value:<placeholder>` | a workflow base only |
| Text | `sound_prompt` (in place of the one the sound rules write) | sound |
| Value | `sound` (a sound workflow), `voice` (a voice workflow) | sound, voice |

A generator block's shared text and a family's text are an archive told to no turn, so `rule:<generator block>` without a pack, `@family:<id>` on a rule or a ruleset part, and a pack of the wrong kind are refused in words (`trialstages.ruleWhat`). A text of a level is said where the text it stands for is. `trial_options` lists every `what` with its current value for a base.

Limits: at most 16 variants (`MAX_VARIANTS`), 16 bases (`MAX_BASES`), and variants (the baseline among them) × bases × repeats at most 64 tiles (`MAX_TILES`): past that the answer is cut and the sheet's tiles become too small to read. Each is refused with the count.

## What the app holds equal

- **Before the earliest change nothing is made again.** Those stages come from the record of the turn. With `from`, the turn is made anew from that stage, once per run, and shared.
- **Variants alike up to a stage share its result.** Each stage result has a print: what the stage is given, the changes that bear on it, the print of what it was made from, and the run. A print is made once. In the grid one prompt is written, two versions of its words exist, and four videos are rendered.
- **Renders follow a change; written texts after a render stay.** Everything rendered after a change is rendered again. A written stage after a render is kept as the baseline has it unless a change names it or `rewrite` lists it; a written stage directly after a written change is written again, since it reads what changed. `rewrite` is refused for a stage before the earliest one made again or after `make`. Each row says which texts were kept.
- **Runs pair up.** Run r of every variant is on the same seed and, where a text is shared, the same writing of it.
- **No variant without a difference.** A variant whose prints equal the baseline's or another variant's is refused before anything is made, naming it. A value equal to the one in force is refused.
- **`find` has to find.** The answer shows the place before and after and how often the words occurred.
- **Nothing live changes.** A trial writes no chat, rule, ruleset, setting or pack; the library's files are byte for byte what they were. `trial_adopt` is the only way from a trial to the live setup.

Trial-only inputs (`src/server/trialinputs.ts`) are an `AsyncLocalStorage` that holds a variant's wording, settings, held chats and tried picture workflows for its own calls, also while another variant runs beside it. Reading goes through it at `rules.inEffect` / `wordingFor`, `rulesets.library` and `store.getSettings`. Writing from inside a trial is refused (rules, rulesets, packs, the character card, `saveChat`) or skipped (`saveSettings`, `ledger.noteText`, `ledger.noteGraph`).

## What comes back

- **The plan as understood**: each variant and what differs in it.
- **A row per base, variant and run**: the changes, the id of what was made (`img-`, `vid-`, `aud-`, `prm-`, `trn-`), seconds with loading apart, what its text models were charged, which texts were kept, and a failure in words. A failed variant does not stop the others.
- **Measured**: a picture's difference from the baseline's of the same run (as `compare_images`), a video's frame by frame (as `video_compare`) and its cuts (as `video_cuts`), whether each `@expect` line was met, and for every kind how much the variants differ against how much a variant's own runs differ. For written texts the measure is the word difference (1 minus the share of distinct words two texts have in common); a variant "differs more than its runs do" past one and a half times the runs' spread plus 0.02. No model is asked: it sees words, not meaning, and the answer says so.
- **One sheet** (`src/lab/sheet.ts`): one picture with a labelled tile per variant and run (at most 2048 pixels a side); for videos a row per variant and run (a row per variant past 8 rows) and a column per moment (first frame, a quarter, the middle, three quarters, last), made of the small frames the measures read. It counts as one picture shown.
- **A kept trial**: `trl-NNN` in the session folder with the plan and every stage result. A call with `of` adds to it; the same call again (matched by base, make, from, rewrite, repeats, a given seed, the baseline and every print) is answered from it and makes nothing, or goes on from it if it was stopped.

## Running

- One render at a time, on one render line shared by every trial of the server, so two trials never hand ComfyUI two jobs at once and a chat's own job waits for one trial job at most. Renders wait until every render of the plan is known, then run grouped by what they load, so each model loads once. Text writing runs three calls at a time, outside the render line. A rendered stage hands the line a piece of work (`RenderWork`) bound to its variant's context, so every ComfyUI job of a stage (the parts, the join, a spoken line) stays on the line.
- **The estimate**: renders, text calls and minutes of the graphics card, each render as long as the same work took last time (`timing.expected`; 40 seconds when none was timed). `planOnly` answers with it.
- **Asking first**: over the lab setting `trialAskMinutes` (10 by default, 0 asks before every trial that renders; Settings, Lab, Advanced) the user is asked Yes or No in the lab view, and the call waits. Anything but a yes makes nothing. A run with no one to ask (the command line) is refused.
- **The budget**: a trial that renders is refused when the turn's render budget is spent before it starts; otherwise it is never cut short, and its renders count against the budget when it ends. Written texts are not counted.
- **A stop** takes the job in hand out of ComfyUI; finished results stay, rows say what was not made, and the answer and the kept trial are marked stopped.
- **After a server restart** a trial being made is kept as stopped (`trial.ts markInterrupted`). Every ComfyUI job of a trial is told to the session as queued and settled (`comfy.withJobHooks`); a job ComfyUI finished meanwhile is collected by the session, and written into the trial when it was a whole video, sound, voice or saved workflow output. The same call again goes on and renders nothing it has.
- **Release**: with the lab setting `trialRelease` on, the app asks ComfyUI to release its models after each group of variants on one model and times it. It is off by default, since a release also unloads what the user's chat uses.

## A blind trial

- Declared in the call, said on the card from the first moment and in the ask-first question.
- **Hidden by the server, not the page.** While it runs the page gets nameless slots filled in the order tiles finish, with no preview and no progress fraction. When it is done it gets the tiles in a shuffle kept with the trial (`blind.order`), each under a random name with its state and its media at `/media/trial/<session>/<trl>/<name>`, and nothing else: no variant, run, seed, media id, details, plan or base. Of several bases, the tiles are shuffled within each base and the base names are shown.
- The labels come back when every tile has a verdict, or when the user presses Reveal (which asks first). The orchestrator reads the full answer as always, with a `blind` line: ask the user to judge, hold its own reading until the verdicts are in.
- A blind tile's media is not served through `/api/audit/media`; `lab:trialCard` reads the card through the audit gate (`docs/screen.md`).

## The card (slice 4)

A `trial` call's row in the lab view becomes the card once the trial has its number (`src/lab/trialcard.ts`, `src/renderer/src/components/LabTrial.tsx`, types `LabTrial…` in `src/shared/lab.ts`).

- The plan in plain words (each change said, and for a change of words the text before and after), closed by default.
- Tiles grouped by base and variant, each waiting, writing, generating, done, failed (with why) or not made; a bar counts tiles done. The tile being rendered shows its progress and, unless blind, the live preview.
- **Verdicts are reviews**: a verdict on a tile is a review of its picture, video or sound, as the review pane gives one. Texts take no verdict, so a blind trial of texts comes back by Reveal only.
- Texts are folded to their first line with a word count unless `showTexts` is set.
- **Videos in step**: one control plays, pauses and scrubs every video of the card together, on the time of the longest; one video at a time plays its sound.
- **The details pane** (`LabTile.tsx`): per render, time as one bar in sections (load, run, release when measured) and memory as bars of the same shape (peak RAM, peak graphics card memory, model files read, in GB; peaks from ComfyUI's `/system_stats` in the poll a render makes anyway), then model, workflow, size, steps, seed and ComfyUI jobs. Per text job: what was done, the model, tokens read and written, cost, seconds and tokens a second. A stage another tile made first is marked shared; totals count every stage once.

## Single shots, `trial_adopt` and the fallback (slice 5)

**The single shots** (`render`, `chat_replay`, `chat_replay_with`, `chat_recaption`, `chat_direct`, `chat_rerun`, `chat_video`, `chat_voice`, `run_graph`) stay, for one-off tries. They run through one core, `src/lab/shots.ts` `runShot`, which does for all nine alike: the argument names, the refusal of a call that lost its main argument, the metering of every text call and ComfyUI job, the common facts of the answer (`made`, `runSeconds`, `textModels`, `charged`, `texts`, beside each tool's own fields), and a record of what was made as a trial of one (`shot-<item>.json`, read with `lab:shotCard` and shown as one tile with the trial's details pane; not a `trl-`, not counted or matched as a trial). What each tool makes stays its own code, because the trial's planner would lose behaviour the tools have: `chat_replay` renders again on the picture's recorded seed and settings (a "no change" variant, which a trial refuses), `render` takes reference pictures and up to four pictures, `chat_video` extends, keeps parts and can stop at the prompt, `run_graph` is brought back after a restart by the session's recovery, `chat_rerun` makes a reply that has none yet and stops after any stage. The trial's stages call the same functions (`pipeline.replayJob`, `recaption`, `redirect`, `turnAgain`, `videoPrompt`, `videoJobFor`, `voiceJobFor`, `makeVideo`).

**Argument names**: every single shot takes the trial's name for an input it has; the old name still works; both with different values is refused.

| Tool | The trial's name | Old name, still taken |
| --- | --- | --- |
| `chat_replay_with` | `caption`, `find` + `put` (words of the caption on record) | `prompt` |
| `chat_recaption` | `caption_model` | `model` |
| `chat_direct` | `director` | `model` |
| `chat_rerun` | `caption_model`, `sent_as` | `caption`, `sentAs` |
| `chat_video` | `motion_prompt`, `sound_prompt`, `end_image` | `prompt`, `soundPrompt`, `lastImage` |
| `chat_voice` | `line` | `text` |

**Lost arguments.** Nothing has a meaning when it is missing: no changes, a change without `what`, a text change without `find`+`put` or `text`, a value change without `to` or `values`. Every such refusal is worded by `trial.ts` `lostWords`: what was wrong, the arguments that arrived, that nothing was made and the same call will be refused the same way, and how the call is written. The trial, the single shots and `trial_adopt` share it. The plan is checked before the graphics card is asked for anything.

**The fallback.** A refusal of a `trial` call is marked `broken` (the call's form: arguments missing, empty, of the wrong type, not readable, an unknown `what`, `make` or stage) or on its merits (a chat that does not exist, no difference, a value in force, the budget, limits). After two broken calls in a row in one session, the answer carries `singleShotsNow`: make each variant with a single shot, naming the tools and what to hold equal by hand (the seed, a written prompt by its `prm-` id, one change a call, a label per call), and the user gets a notice in the lab view that also pops up over the page. Both calls go into the model's record of broken calls (`offers.ts` `noteBroken`). A trial made or refused on its merits sets the count back.

**`trial_adopt`** `{trial, variant, reason}` (`src/lab/adopt.ts`) makes one variant live, change by change, through the setters the lab has always had, with the tested values: a story block through `rules_write`; a generator block's pack text through `pack_write` with the trial as its proof (`src/lab/proof.ts`); a ruleset part through `ruleset_write`; models through `set_text_models`; picture settings through `set_app_settings`; video workflows and numbers through `set_video` (the standard profile); sound and voice workflows through `set_sound`. Each change comes back adopted, already in force (nothing set), not adoptable (a word of one turn's text, a seed, `graph:`, `value:`, a family's text) or refused. Refused in words: a lost `trial` or `variant`, a trial that does not exist or is still being made, the baseline, an unknown variant, a blind trial whose labels are not back.

## Several bases, scripts, saved trials and the regression set (slice 6)

- **Several bases**: each base is planned as a trial of its own (`planOne`) within one call, one seed and one kept trial. Nothing is shared between bases: every print of a trial of several bases is salted with its base. A change has to apply to every base; a base's refusal is given as `On the base "<name>" (base i of n): …`. The answer has `base` on every row, and `measured` has `perBase` and `acrossBases` (per variant, on how many bases it differed from the baseline more than its runs differ). The sheet has a block of rows per base; the card a block per base.
- **A script base** is played through `pipeline.turnAgain` on a chat the trial holds in memory (`TrialInputs.chats`, read by `store.getChat` inside the trial's calls only, never written or listed): a chat cut after `message`, or a new chat from a card's opening (`pipeline.chatOfCard`, not saved). The turns before the last are written and directed once per run (`trialstages.ts` `scriptTurn`: no picture); `make` is made on the last turn. A change that holds for every turn (a rule block, a ruleset part, a model) and bears on the reply or direction plays the script again from its first message for that variant (`historyChanges`). A comparison of earlier turns is a trial of a shorter script.
- **Saved trials** (`src/lab/savedtrials.ts`, `src/server/savedtrialfiles.ts`): `trial_save {trial, name, about?, pack?, replace?}` keeps a trial call (or the id of a kept trial, a blind one only once revealed) under a name in `library/trials/<name>.json`, or `<name>-private.json` until everything in it is rated public (`docs/screen.md`); a name ending in `-private` or `-nsfw` is refused, and old `-nsfw` file names are renamed once at start. `trial_saved {name?}` lists them or gives one whole; `trial_run {name, changes?, repeats?, label?, planOnly?, rating?}` runs one with its changes added. A saved trial with no changes makes the baseline alone: a check of the app as it is. A pack's regression set per input type names a saved trial that every proof of a pack text includes. Only `trial_saved` hands a saved trial out; pack and style files do not carry them. A `trial_run` row is a trial row (card, blind veiling from the first event by `LabItem.blindRun`, the fallback count).
- **The regression set** of the shot library (`docs/shot-library.md`) is saved as `{"shotScenes": {"chat", "message", "only"?}}`: each run reads `scripts/shotscenes.json` and makes a base per scene, a one-message script sent with video, one run, `make: "video"`. Each scene is then checked by `src/lab/shotchecks.ts` (shared with `scripts/shotset.mjs`, no imports so plain Node loads it) on the frames the trial read from ComfyUI (no ffmpeg), and handed to the Rules page as a run (`src/lab/shotrun.ts`; `shottests/<YYYYMMDD-HHMM-label>[-variant][-rN]/<scene>/` with `sheet.png`).

## Styles and picture workflows

- **Styles** (`docs/styles.md`): a trial and a single shot are made in the style of their base (`trialstages.inBaseStyle`, `styleOfBase`; `runShot` likewise), and planning is done in it (`trial_options` names the style). A trial's values are laid over the style's. `trial_adopt` writes a picture or video value into the base's style when that is not the default style, else into Settings, and says where; bases that take a value from different places get it refused.
- **`picture_workflow`**: a saved picture workflow of the lab (tried as saved, without adopting it, through `TrialInputs.pictureWorkflows`), or an adopted one (since 2026-12-19 there is no built-in graph; one with `{{reference}}` stands in for the reference workflow, which makes the pictures built on reference images). The variant's picture is made with it and its kept values, the variant's other changes laid over them (`trialinputs.trialSettings`, `picturerecords.comfyFor`). A variant whose workflow has no input for one of its changes (a model, add-ons, sampling values) is refused at plan time. `trial_adopt` adopts it as `set_app_settings workflow` (or `referenceWorkflow`, for one with `{{reference}}`) does, a saved one into the library first. `render` and `chat_replay_with` take `picture_workflow` for the call alone.

## The pieces in the code

| File | Holds |
| --- | --- |
| `src/lab/trial.ts` | reading and checking the call, variants, prints, the runner, kept trials, the answer and its measures |
| `src/lab/trialstages.ts` | the stages: what each reads, which `what` belongs to it, how it is made through `pipeline.ts`, a base's style |
| `src/server/trialinputs.ts` | trial-only inputs that hold for one variant and never reach disk |
| `src/lab/tools.ts` | `trial`, `trial_options`, `trial_adopt`, `trial_save`, `trial_saved`, `trial_run` as thin entries; the single shots |
| `src/lab/shots.ts` | the single shots' shared core |
| `src/lab/adopt.ts`, `src/lab/proof.ts` | `trial_adopt`; the proof a pack text write names |
| `src/lab/savedtrials.ts`, `src/lab/shotrun.ts`, `src/lab/shotchecks.ts` | saved trials; the regression set as a trial and its checks |
| `src/lab/sheet.ts` | the contact sheet |
| `src/lab/trialcard.ts`, `src/shared/lab.ts` | the card as the page is sent it, a blind trial's included |
| `src/renderer/src/components/LabTrial.tsx`, `LabTile.tsx`, `LabShot.tsx` | the card; the tile and details pane; a single shot's row |
| `src/lab/guides.ts` | the guide given to the orchestrator with its first trial |
| `scripts/trialtest.ts`, `trialpicturetest.ts`, `trialvideotest.ts`, `trialcardtest.ts`, `trialshotstest.ts`, `trialbasestest.ts` | checks on made-up data with stand-in services |

## Limits

- Release is not an event of its own in ComfyUI (a model stays loaded until another needs the room), so it is measured only when `trialRelease` asks for it.
- Memory peaks are ComfyUI's own report, its process's view: memory held by its model cache counts as used.
- The estimate is from the last render of the same work and may be off for a model rendered once.
- Reading every video's frames after a trial costs one ComfyUI job a video; after a stop no frames are read.
