# Rule isolation: every model has its own prompting

How the wording a picture or video model is told is kept per model, and how a style names the models it makes with. `docs/architecture.md` has the detail of each piece ("A style's models: no swaps by condition", "Rule isolation: every model has its own prompting", "Rule isolation, slice D: the pages", "How a motion prompt is put together").

Code comments name four parts of this design by letter: **A** is the wording per model (generator blocks, input types, the lookup, the archive, copies, proof, unguided marks, the director's sheets, the migration); **B** is how a video prompt is put together; **C** is a style's models; **D** is the pages.

## Why

Wording that every model shares lets a change made for one model reach every other: a rule block rewritten while working on one style, a Settings change made for one style, or a model change that leaves the new model with generic wording. Prompting also differs per checkpoint, not just per base model: a natural-language picture model, a tag-list checkpoint and two video models each want their own approach, and two finetunes of one base can differ in trigger words, how much motion they take and what they ignore.

## The principles

1. **Wording written for a generator belongs to one checkpoint and one input type**, and to nothing else. There is no shared level, no family level and no inheritance, so a fix made for one model cannot reach another.
2. **Story wording is one set for every style**: the writer's rules, the director's story rules and the line said in a video.
3. **A style is every visual thing a chat can make**: it names all its models in one place.
4. **What the app can put together is not left to a model.** The first frame and the spoken line go into the video prompt by template.
5. **The floors are fixed** (`src/server/floors.ts`): every story model and every negative prompt gets them, and neither the lab nor the user can edit them.

"Checkpoint" here is the pack: the app's record of one model as it is used. The input type follows from the workflow's role.

## Who does what in a turn

| Step | What it writes | What it is told |
| --- | --- | --- |
| Writer | the reply | story rules (`writer.video`, rulesets' `writer` part) |
| Director | scene, staging, shot, camera, where the line falls | story rules (`director.extra`, rulesets' director parts) and the **director's sheets** of the picture model and the video model in force |
| Caption writer | the picture prompt | the picture pack's own caption blocks for its input type, and rulesets' `caption` part worded for that pack |
| Motion prompt | the changes over the clip | the video pack's own `video.rules` and `video.default` for its input type, and rulesets' `video` part worded for that pack; the opening and the line are put in by template |
| Line pick | the line said in a video | story wording (`video.line`, rulesets' `line` part) |
| Negatives | | the style's and the alternate's terms, then the negative floor |

## Generator blocks, input types and the lookup

- **Generator blocks** (`shared/packs.ts` `PACK_BLOCKS`): picture `caption.rules`, `caption.extra`, `caption.standard`, `caption.alternate`, `director.picture`; video `video.rules`, `video.default`, `director.video`, `video.opening`, `video.dialogue`. Every other block is a story block, shared by every style.
- **Input types** (`PackInput`: `main`, `end`, `extend`; `PACK_INPUTS`, `inputOfRole`): a pack's text is kept under `textKey(block, input)`, which is `<block>` for the main input type (text-to-picture, image-to-video) and `<block>#end` (first-and-last) or `<block>#extend` (continue a video) for a video workflow of that role. A picture pack has `main` only. Trial keys are `rule:<block>@<pack>` and `rule:<block>#<input>@<pack>`.
- **The lookup** (`rules.ts` `wordingFor(id, pack?, input?)`): for a generator block, a trial's text for the key, else the pack's own text of the key, else `''`. No pack gives `''`. There is no fallback to a shared text, a family or another input type. Story blocks are looked up as before (`inEffect`).
- **Rulesets' generator parts** (`shared/rulesets.ts` `stackOf`): the `video` and `caption` parts are told only as worded for the pack (`videoFor[pack]`, `captionFor[pack]`). `ruleset_write` of those parts requires `pack`.
- **The pack that is read** is the one of the workflow that actually runs, never the style's main model (`pipeline.ts` `videoPackOf` with `runs`; `packs.ofPicture` for pictures).

## The director's sheets

`director.picture` and `director.video` (`prompts.ts` `directorPicture`, `directorVideo`, `sheetBlock`) say what the picture model and the video model in force can use and show. The picture pack's sheet is told on every directed picture. The video pack's sheet is told on a turn sent with video (the standard profile's pack, since the alternate of the video is not known yet when the turn is directed) and when a video is directed from a picture (the pack of the workflow that makes it). Each is said after one fixed line naming the model, and only when the pack has a text. A sheet is a generator block and goes through the same proof as any other.

## A model with no rules yet

Its turns go ahead. The caption writer and the motion prompt write without model guidance (the opening and the line are still put in), and the picture or video records the blocks it lacked (`rules.unguided`; `SceneImage.unguided`, `SceneVideo.unguided`, string arrays of block ids). A picture is marked only for its base blocks (`caption.rules`, and `caption.standard` or `caption.alternate`): `caption.extra` and `director.picture` are additions that may stay empty. A video is marked for `video.rules`, `video.opening` and `video.dialogue` as read (`prompts.ts` `videoUnguided`). The turn's flow says "no rules for this model", and the picture or video has a small chip that links to the model's rules (`SceneMedia.tsx` `UnguidedMark`).

## A new model starts from a copy

When a model gets rules for the first time they are a **copy** of another model's, of another input type of the same model, or of the archive, or a blank page. After that the two are separate.

- **A copy** (`packs.copyTexts`; the lab's `pack_copy`, the page's `packs:copy`) has origin `copied`, `copiedFrom` (a pack id, `archive` or `archive:family:<id>`) and `untested: true`. It does not write over a key the pack has unless asked to.
- **Change before you add.** A copy may carry rules that do not fit, and an orchestrator tends to cover a misfit by adding rules on top. The lab's guides say that changing or removing a line comes first and adding one is the last resort.
- **Every write of model rules by the lab names its proof** (`lab/proof.ts` `proofOf`). `pack_write` of a generator block takes `trial`: a trial of the session that is finished, revealed if it was blind, tried the very key written, and whose bases include every base of the pack's regression set for that input type. Anything else is refused in words and writes nothing. The proof does not judge which variant won. The answer says how the text's length changed. `trial_adopt` goes through `pack_write` with the trial as its proof.
- **A regression set** per pack and input type (`ModelPack.regression`, set with `pack_regression`) is the name of a saved trial of fixed made-up bases. The shot library's set can serve as one (`shotScenes`, `docs/shot-library.md`). A change is adopted when it wins on its own case and loses nothing on the set.
- **A write through a trial** makes the origin `tested`, clears `untested` and drops `copiedFrom` (the packs history keeps it). A pack text has no mode: it is the whole text.
- **The user's own edit** on the Rules page (`packs:ownerWrite`, `packs:ownerClear`) needs no trial. Its origin is `owner`, it is always marked untested, and the mark goes when a trial passes with the text.

## The archive

The shared texts of the generator blocks (saved and default) and the family texts stay where they are kept and are told to no turn. They are readable and copyable: `rules.archivedShared`, `packs.archiveOf`, the lab's `rules_archive`, the audit API's `rules:archive`. A copy from the archive (`prompts.ts` `archivedForCopy`) adds once the advice that left the code when video prompts came to be put together (`LEGACY_VIDEO_WORDING`, below). Families are labels only now: `packs:familyWrite` and `packs:familyClear` are refused (`modelrules.familiesRetired`), and `styles:writeOwn` refuses a `family:` key.

Pack files are version 3: the texts per input type with `copiedFrom` and `untested`. They leave out the regression set, which names a saved trial of the machine it was made on. Files of versions 1 and 2 are read as before, their texts as the main input type's.

## The lab's tools

- Every write of generator wording names one pack and one input type. No tool writes generator wording for every model.
- `rules_write` and `rules_reset` refuse a generator block in words. `family_write` and `family_clear` always refuse.
- `pack_write` requires `trial`; `pack_clear` takes `input`; `pack_copy`, `rules_archive`, `pack_regression`, `pack_opening`.
- A trial of `rule:<generator block>` without a pack, or of a family, is refused (`trialstages.ruleWhat`).
- `set_video`, `set_app_settings` and `pack_use` take `style`, required: `"default"` writes Settings, another style's id writes that style's own values. Without it the call is refused in words.
- `style_rules` reads a style's rules with every tag a turn in it would carry, Settings' default chat tags included (`StyleRules.fromSettings`).

## How a video prompt is put together

The motion prompt is three pieces, and the app joins them (`pipeline.ts` `videoPromptFor`, the pure `videoassembly.ts` `assembleVideoPrompt`). Each piece is worded by the video pack for the input type of the workflow that makes the clip.

1. **The opening, put in.** The first frame, introduced by the pack's `video.opening` template (`{{first}}`, and `{{last}}` for a first-and-last video). Where its words come from is a setting of the pack (`ModelPack.video.opening`, `OpeningSource`, the lab's `pack_opening`):
   - `caption` (default): the picture prompt the first frame was made from, word for word. The director's staging holds who, where and what they do, but not looks or clothing, so the picture prompt is the only text that names every element of the first frame.
   - `converted`: one call (`prompts.ts` `videoOpeningMessages`) rewrites the picture prompt into the video model's format by the rules that follow a line of `---` in the same block, leaving nothing out. Those rules are told to the conversion call only. With no rules, or a failed call, the caption stands and the video's pieces say so.
   - `staging`: named in the type and refused in words when picked (not built).
   An empty template is taken as `{{first}}`. Only a clip that starts on the picture has an opening: a later part of a video in parts and an extension are given the picture the video started from and the prompts of the video so far, without their openings.
2. **The changes, written.** The one piece a model writes (`prompts.ts` `videoChangesMessages`): for each element of the opening, whether it stays or how it changes over the seconds the workflow makes, and what the camera does. It is told only the video pack's rules for the input type, the turn's ruleset `video` part for that pack, and the director's decisions. Where something is said it writes markers (`[[SAY 1]]`, …), never the words. When the changes let go of an object the caption does not show, the writer is asked again for the changes only (`firstframe.ts` `releasedPromptCorrection`).
3. **The line, put in.** The picked line goes in at each marker by the pack's `video.dialogue` template (`{{words}}`, `{{who}}`, `{{voice}}`, `{{n}}`). An empty template puts no words in and takes the markers out. The line still goes to the workflow as `{{speech}}` / `{{speechText}}` whatever the template does.

How a model wants speech or a camera move worded is the model's wording, not code: what the code once said of it is `prompts.ts` `LEGACY_VIDEO_WORDING`, which ends the shipped default of `video.rules`. A pack with its own `video.rules` has what its own text says. The video keeps `SceneVideo.pieces` (per part: input, opening and its source, the changes with markers, where each piece of the line went) and `SceneVideo.unguided`. A trial tries the templates as `rule:video.opening@<pack>` and `rule:video.dialogue@<pack>`; the opening source is a pack setting, not wording.

## A style's models

A style names its models: **its picture checkpoint, its video model** (the standard profile), **a picture model per alternate where the owner chose one** (`comfy.byAlternate[name]`, added 2026-12-19: allowed, not preferred, since another checkpoint changes how the character looks; a style of its own is the recommendation) **and a video model per alternate** (`video.byAlternate[name]`, `shared/alternates.ts`). Everything is in `src/server/stylemodels.ts`.

- **No model swaps by condition.** What may differ by a ruleset's tags is add-ons, included or left out: a ruleset's LoRAs, or a video workflow of the **same checkpoint** as one of the style's video models with its add-ons in the graph. Such a workflow stands in for that model's workflow, for the videos that model makes. A ruleset's picture model, or a video workflow of another checkpoint, is never swapped in.
- **Same checkpoint** means the same pack (`checkpointOf`: the workflow's pack; else the pack or file of its graph's main model, as `packs.ensure` would place it). Picture models are compared by file name with the style's (`pictureCheckpoint`).
- **Writing a swap is refused in words** that say what is allowed: `checkUsesWrite` (`ruleset_uses`, `rulesets:setUses`), `checkAlternateWrite` (`set_video`, `pack_use`, `settings:save`), `checkStyleWrite` (`style_write`, `style_create`, `styles:save`). A value sent back as the ruleset already holds it is not a new swap.
- **At turn time nothing of another checkpoint is applied, and nothing is deleted.** The record says so: `SceneImage.leftOut`, the video's note (`SceneVideo.error`), `notApplied` in the lab's video calls.
- **One answer for a style's models**: `modelsOf` (`StyleModels`), on `styles:overview`, `style_list` and `styles:models`. What the library holds and does not apply: `styles:notApplied` (counts and ids; also in the audit API).
- **Settings' default chat tags belong to the default style.** A chat of another style with no tags of its own carries only its style's tag, and a character's greeting is directed with the tags of the chat's style (`firstMessageTags`).
- **Kinds of shot** stay story wording for the director: the director states a shot's movement, and each video pack's rules word it.

### The style owns its models

An alternate's video model may be another checkpoint than the style's video model (a finetune with a file of its own): it is the style's choice, not a ruleset's. It makes every video of that alternate with its own numbers, and the motion prompt and the video direction read its pack. One video is made by one model: its workflows for an end picture and for continuing must be of its own checkpoint. One of another checkpoint is refused when written and, if kept from before, not used and listed (`modelsOf`, `styles:notApplied`). Without an end workflow of its own, a video of that alternate that would end on a picture is refused in words (`pipeline.noEndWorkflow`); without a workflow for continuing, its own workflow makes the later parts from the last frame. A video being made longer goes on with the profile whose workflow made it. `pack_use` with an alternate's name as its slot, or a pick on the Styles page (`stylemodels.withItsRoles`), puts a pack's workflows on that profile together.

Every style other than the default one holds every picture and video value (`holdsAll`: `WHOLE_IMAGE_KEYS`, every profile's `STYLE_PROFILE_KEYS`, `parts`, `highLength`), so a change of Settings, which are the default style's, reaches no other style. A new style, a copy, an import and a style from a preset start from the default style's values of that moment (`stylescope.wholeValues`); `null` copies them again.

## The pages

- **The Rules page**, "Rules for each model" (`components/ModelRules.tsx`, read with `packs:rules`, `server/modelrules.ts`): every pack with its texts per input type, each with its origin, where it was copied from, the untested mark and the regression set; "No rules for this model" where an input type's base blocks have no text; edit, take away and start from a copy. The archive is read-only, with "Copy to a model…". Rulesets' `video` and `caption` parts are shown per model, their general and family texts as archive; a ruleset's picture model is shown as kept and not applied.
- **The Styles page** (`components/StylesView.tsx`) says in one place what a style is made with: the picture model, the video model and each alternate's video model with their workflows, and what is kept and not applied. Its rule book shows only what is told.
- **The turn** has the "no rules" chip and the flow's line.

## Switching an existing library

Two switches run once, at the first start of a build that has them. Each copies the files it writes into a backup folder first, writes its record last (a run that fails is tried again at the next start; a library with the record is never touched again), and logs counts only.

- **The isolation migration** (`server/isolationmigrate.ts` `migrateAtStart`; backup `library/before-isolation`, record `library/isolation-migration.json`, audit call `isolation:migration`). For every pack a style uses (each style's picture pack, the workflows of every video profile in every role, the workflows rulesets name), what the pack was told before (`rules.composedArchive`) is written as its own text of each generator block and input type it runs, `copied` from `archive` and untested; a text the pack already has is kept. Rulesets' general or family `video` / `caption` parts are written into `videoFor` / `captionFor` of those packs where there is none. `LEGACY_VIDEO_WORDING` is added once to each `video.rules` text it writes or keeps. `scripts/isolationmigrate.ts` is a dry run on a scratch folder (`--apply` writes).
- **Style pinning** (`server/stylepin.ts` `pinAtStart`; backup `library/before-style-pinning`, record `library/style-pinning.json`, audit call `styles:pinning`): every style is made whole with the values a turn in it read at that moment (`styles.makeWhole`), so nothing any style makes changes.

`scripts/turndump.ts` with `SCENECHAT_DUMP_MIGRATE=1` applies the migration before its turns, so the model messages and graphs can be compared with a build before isolation.

## Checks

`scripts/isolationtest.ts`, `isolationstarttest.ts`, `isolationpagestest.ts`, `videoassemblytest.ts`, `stylemodelstest.ts`, `styleownstest.ts`, `layerstest.ts`, `stylepagetest.ts`; `scripts/isolationdemo.ts` fills a scratch folder with made-up models, styles and chats for screenshots. All run on made-up data and stand-in services.
