# Styles: one setup per look

A **style** is everything that decides how a chat's turns are made, kept as one thing that can be made, changed, duplicated, written to a file and picked per chat: its picture model, its standard video model, the video model of each alternate (`src/shared/alternates.ts`) with all their values, and its own rules for each step of a turn. The same character can be played in any style. The writer and director models are not part of a style: they are in Settings and serve every style.

`docs/architecture.md` has the sections "Styles: the way a chat's turns are made", "The levels of a style's rules", "Picture workflows: pictures from any model", "The Styles page", "A style as a file" and "A style's models: no swaps by condition"; `docs/rule-isolation.md` says how a model's own rules are kept. This file is the overview. Code comments name its parts by slice number: slice 1 is a chat carrying a style (the sections from "Which style a turn is made in" to "How a turn runs in its style", and "Trials and single shots in a style"), slices 2, 3, 5 and 6 have sections of their own below.

## Words

- **Style**: one named way of making a chat's turns. A chat is in exactly one.
- **Standard** and **Alternate**: a picture or video is standard unless the director judged that one of the user's alternates holds of it. A style holds a standard video profile and, per alternate, a video profile of its own if it has one (`video.byAlternate`); an alternate it has none for is made with the standard profile.
- **Pack**: the app's record of one model (`docs/architecture.md`, "Model packs"). **Workflow**: a ComfyUI graph the app runs.
- **Own rules**: the rulesets of the style's tag.

## Which style a turn is made in

- A chat can switch style at any time; the switch changes new turns only. A turn keeps the style it was made in (`Swipe.style`), and a picture or video of an older turn made again uses that turn's style.
- A new chat starts in its character's default style (`Character.style`); a card that names none uses the app's default (`Settings.style`). The quick start on a card in the list uses the card's default; the character's own page offers another style beside the start button. `createChat` and `pipeline.chatOfCard` write the chat's style.
- A character in a second look is a variant of the card with another default style ("Make variant"); a card has no pictures per style. A card's own pictures (reference, turned views) are made in the card's default style (`pipeline.styleOfCard`: the card's, else the app's, else the default one).
- The **default style** (`DEFAULT_STYLE`, named "Default") is always there, in memory if the library has no styles file; `styles.ensure` writes it at start. It holds no values: it is made with what Settings has, and Settings, Images and Video edit it. It can be renamed and given a tag, not removed.

## What a style holds

A record in `library/styles.json` (`src/shared/styles.ts` `Style`, `src/server/styles.ts`): `id`, `name`, `about`, `tag`, `image`, `video`, `fromPreset`, and when it was made and changed. Changes are logged in `styles-history.jsonl`. The file is a split store (`privatefiles.readSplit` / `writeSplit`): a style whose name or sentence the screen has not rated public is kept in `styles-private.json`.

- **`tag`**: an always-on tag of the ruleset library that every turn of the style carries; its rulesets are the style's own wording. It is checked when written (always-on, not conditional, not a kind of shot, not built in); a tag that later stops being one is dropped by the filter every chat tag goes through (`knownTags`). Settings' default chat tags belong to the default style only (`styles.ownOrDefaultTags`).
- **`image`**: the picture values, keys of `settings.comfy` (`STYLE_IMAGE_KEYS`: model files, add-ons, sampling, the negatives including `standardNegative` and `alternateNegatives`, `megapixels`, `workflow`, the picture workflow, and `referenceWorkflow` and `useReference`, the pictures built on a reference picture). Under a named workflow the other values are laid over the values kept with that workflow.
- **`video`**: the standard profile's keys (`STYLE_PROFILE_KEYS`: workflow, end and extension workflows, size, length, fps, negative, interpolation, …), `byAlternate` (a profile per alternate, which may be another checkpoint, with its own workflows for an end picture and for continuing), `parts` and `highLength`.
- Every value is cleaned as a hand-edited file is: a file name that could leave the models folder, a workflow name that cannot be one, a number out of range and an unknown key are left out.

A style does not hold: the writer and director models, characters, the persona, a chat's direction, the kinds of shot, keys, model files, or the PC's own picture settings (the ComfyUI address, live preview) and the defaults for a new chat's aspect and point of view, which stay in Settings.

What the models of a style may be is in `src/server/stylemodels.ts` (`docs/architecture.md`, "A style's models: no swaps by condition"): a picture checkpoint, a standard video model, and per alternate a video model that may be another checkpoint, and a picture model where the owner chose one (another checkpoint is allowed but not preferred: the character looks different in that alternate's pictures, so a style of its own is recommended). Two styles are built in on every install: Default Public (Settings' models) and Default Private (marked private, models of its own, filled from Settings while it has none). A style can be marked private (everything of a chat in it is private at once, unasked) or public (a label; the screen still checks it), on the Styles page or by the lab; only the owner lifts a private mark (`docs/architecture.md`, "A style's mark"). Rulesets may add or leave out add-ons; a ruleset's model or workflow of another checkpoint is never swapped in, and the turn's record says so. A pick of a video model on the Styles page brings its pack's end and extension workflows and the numbers kept with the workflow (`stylemodels.withItsRoles`).

## Every style owns its values

A style other than the default one holds every picture and video value, each alternate profile it has included (`holdsAll` in `src/shared/styles.ts`), so a change of Settings, which are the default style's values, reaches no other style. A new style, a copy, an import and a style made from a preset start from the default style's values of that moment, copied (`stylescope.wholeValues`, called by `styles.put`). A change is put over what the style holds, key by key; `image: null` or `video: null` copies the default style's values again. A change that names another picture workflow brings back the values kept with it, with the values the change gives laid over them.

Styles saved when a style held only the values it set are made whole once, at the first start that finds them (`src/server/stylepin.ts`, `styles.makeWhole`), each with the values a turn in it read at that moment, so nothing they make changes. The styles files are copied first into `library/before-style-pinning`; the record `library/style-pinning.json` is written last, so a run that fails is tried again, and a library with the record is not touched again. The audit call `styles:pinning` reads the record (counts and ids).

The lab's `set_app_settings` and `set_video` take `style`, required: `"default"` writes Settings, another id writes only the changed keys into that style.

## How a turn runs in its style

A turn runs inside a scope that lays the style's values over the saved settings for that turn only (`src/server/stylescope.ts`, an `AsyncLocalStorage`, `styleSettings` / `laidOver` / `withStyle`), so the places that read the settings need no change. It is a scope of its own beside the lab trial's (`src/server/trialinputs.ts`), because a trial refuses every write and a turn has to save its chat. The order is: saved settings, then the style, then a trial's values.

- Each entry point of a chat starts in a style if none is in force for that chat yet: the style of the variant it remakes (`Swipe.style`, else the chat's), or the chat's for something new. Entered twice for one chat it does nothing the second time; a scope of another chat never holds for this one. A chat that does not exist runs in the app's default style, so the entry point can say there is no such chat.
- **Nothing of a style reaches `settings.json`.** `store.saveSettings` merges into the saved settings, not into the ones with the style laid over.
- `pipeline.chatTagsOf` outside a turn goes by the chat's own style and the app's, not the card's; everything that makes something is inside a scope.

## What each step is told (slice 3)

`src/server/stylerules.ts` (`styleRules`, the lab's `style_rules`, the call `styles:rules`) lists, per step, every text in the order it is said, with its level, read as a turn in the style would read it.

| Step | Rule blocks | One model (pack) | The style's own and the moment's tags |
| --- | --- | --- | --- |
| Writer (the reply) | `writer.video` | no | the `writer` part |
| Director (the direction) | `director.extra`, plus the picture and video packs' sheets (`director.picture`, `director.video`) | the sheets only | the `director` part (always-on tags only) |
| Caption writer (picture prompt) | none told: the shared text is archive | the picture pack's own `caption.rules`, `caption.extra`, `caption.standard` or `caption.alternate` | the `caption` part as worded for the picture pack |
| Motion prompt of a video | none told: the shared text is archive | the video pack's own `video.rules` and `video.default` per input type, and its templates `video.opening` and `video.dialogue` that the prompt is put together with | the `video` part as worded for the video pack |
| The line said in a video | `video.line` | no | the `line` part |

- The story steps (writer, director, line) are told the shared rule blocks and the rulesets open for the turn. The generator blocks (`PACK_BLOCKS` in `src/shared/packs.ts`) are told only as the pack of the model in use has worded them for that input type; their shared and family texts are kept as an archive and told to no turn (`docs/rule-isolation.md`). A step whose model has no text gets none, and the picture or video is marked "no rules for this model".
- Families of models are retired: `family_write`, `family_clear`, `packs:familyWrite` and `packs:familyClear` refuse, and a family's label is only a label.
- The **caption part** stands after `caption.extra` and before the fixed line on adults and real people (`CAPTION_FLOOR`), going by the turn's tags. The **director part** stands after `director.extra`, before the user's standing and chat directions, and goes by the chat's always-on tags only, since the director reads it before judging a conditional tag (`ruleset_write` refuses it in a ruleset of a conditional tag or a kind of shot). `CAPTION_FLOOR`, `SOUND_FLOOR` and the floors of `src/server/floors.ts` stand outside every level.
- `@when` and `@expect` lines work inside every text.
- A style cannot hold its own copy of a shared block: a style that has to differ writes the difference in its own rules.
- **Own rules** (`styles.writeOwn`, `clearOwn`; `styles:writeOwn`, `styles:clearOwn`): the ruleset of the style's tag alone, parts `writer`, `director`, `caption`, `video`, `line`. Caption and video are written for the style's model (`captionFor` / `videoFor` keyed by the pack); the others are one text for every model, and a key given with them is refused (`modelrules.ownRuleKey`). A style with no tag gets one of its own with its first rule. Taking a rule away writes the part empty; the tag and its ruleset stay.
- **Duplicate** (`styles.duplicate` with `ownTag`, through `style_duplicate` and `styles:duplicate`) gives the copy an always-on tag of its own, named after it, and copies every ruleset that has the source's tag with the new tag in its place (`rulesets.copyForTag`). **Remove** says how many chats and cards name the style and what they fall back to (a chat to its character's style, else the app's default); its tag and rules stay in the library.
- The lab's tools: `style_list`, `style_rules`, `style_create` (name and sentence required), `style_write` (changes a style that exists; refuses a call with nothing to change in words; a workflow saved in the lab that its values name is checked and copied into the app with its pack, Settings untouched), `style_duplicate`, `style_remove` (asks the user, with the counts). The guide `styles` (`src/lab/guides.ts`) says how to make a style with another picture model.

## Pictures from any model (slice 2)

Since 2026-12-19 the app has no picture graph of its own (it had one, written for MOSS-Image, until then): every picture is made by a **picture workflow** (`src/server/pictures.ts`, records in `src/server/picturerecords.ts`): ComfyUI graphs in API format with placeholders, adopted into `library/picture-workflows/<name>.json` from the lab's saved workflows. A name is a picture workflow's or a video workflow's, never both. With none set up, a picture is refused in words.

- The values that belong to a workflow (model files `unet`, `clip`, `vae`; `loras`; `steps`, `cfg`, `sampler`, `scheduler`; the negative; `megapixels`) are kept with it. Picking another workflow keeps the old one's values with it and brings back the new one's; a workflow never in force starts with no model files and no add-ons, so a style never inherits another family's files. What a model file needs (`modelNeeds`) is one list by file name in Settings.
- Pictures built on a reference picture are made by a second picture workflow, the reference workflow (`referenceWorkflow`, with `{{reference}}` and optionally `{{reference2}}` in `LoadImage` nodes). Without one, what needs a reference picture (a card's turned views) is refused in words, and scene pictures are made from their caption alone whatever `useReference` says; a card's front reference is made from its prompt alone. (Layout boxes were dropped with the built-in graph.)
- The app makes a picture pack for each adopted picture workflow. A ruleset's picture uses for another pack are passed over and said on the picture (`SceneImage.leftOut`); so are add-ons the workflow has no slot for.
- The caption prompt's fixed opening says "the image model" with the family label its pack carries, or no name.
- Settings, Images shows the picture workflow in force and picks another; under an adopted workflow the file pickers list what its loader nodes offer (`pictures.pictureOptions`, `comfy.nodeOptions`, asked of ComfyUI one class at a time; the call `picture:options`). A form that names another workflow is saved as that workflow's (`store.saveSettingsForm`).

## Trials and single shots in a style

The lab's trials and single shots (`docs/trial-tool.md`) call the pipeline's inner functions, not a chat's entry points, so they enter the style themselves: `withInputs` in `src/lab/trialstages.ts` (`inBaseStyle`, `styleOfBase`) and `runShot` in `src/lab/shots.ts`.

- A trial is made in the style of its base: the base's turn's style when it keeps one, else its chat's (a script base: the chat it starts from, or the card's default for a script from a character), else the app's. A single shot reads the same from its chat and message or kept turn, so `chat_rerun` remakes a turn in the style it was made in. A trial's values are laid over the style's, so a trial's value wins.
- `trial_adopt` (`src/lab/adopt.ts`) writes a picture or video value where the base takes it from: into the base's style when that is not the default style, into Settings otherwise, and says where. Bases that take a value from different places get it refused, naming them; the rest is adopted. "Already in force" reads the value as a turn in the style reads it.

## The Styles page (slice 5)

`src/renderer/src/components/StylesView.tsx`, reached from the sidebar (`#/styles`, a style at `#/styles/<id>`); the types are in `src/shared/stylepage.ts`, the list's counts in `src/server/stylepage.ts` (`overview`).

- The list: each style with its models and counts. "Chats in it" goes by what each chat would be made in now (its own style, else its character's, else the app's); "Characters" counts those whose new chats start in it.
- A style's page: its models in one place (`styles:models`, `modelsOf`: the picture model, the video model for each kind of video, the video model of each alternate or "no model of its own", what rulesets add and what is kept and not applied), each with a link to its rules; the rule book per step with only what is told (`styles:rules` with `page`); and its own rules, written part by part.
- "New style" asks only for a name: a style with the default style's values and a tag of its own. "Duplicate" asks for a name first. The model pickers save at once and reload the rule book. The values under Advanced are shown read-only; the default style shows Settings' values with links to Settings.
- The chat header's drop-down lists every style; the entry with no value makes the chat follow its character's or the app's default again. The card editor and Settings each list every style once for the default.
- The audit API reads `styles:overview`, `styles:rules`, `styles:models` and `picture:options` through its gate (`docs/screen.md`).

## A style as a file (slice 6)

A style written to a file works on another PC (`src/server/stylefile.ts`, the format in `src/shared/stylefile.ts`, the folder in `src/server/stylefilestore.ts`; the calls `styles:export`, `styles:files`, `styles:check`, `styles:import`, `styles:fromPreset`; the lab's `style_export`, `style_files`, `style_import_check`, `style_import`, `style_from_preset`).

- The file holds the style, its picture and video packs as pack files inside it (`packfile.exportBundle`, read by `packfile.check` / `importBundle`, with a pack file's choices under `picture` and `video`), and its own rules: its tag and that tag's ruleset alone. It says in `leftOut` what it does not carry: text models, characters, chats, keys, the PC's settings, shared rule blocks, rulesets of other tags, and saved trials (a saved trial names chats and bases of the PC it was saved on).
- The reference workflow is named, never carried: a style that names one needs it adopted on the reader's PC too.
- A tag is never merged or shared: an imported style gets a copy of its rules under a free tag of its own, so a change to one style's rules is not another's. Only a tag here with other content is a choice (`own` or `skip`). A picture workflow is "the same" only with the same graph and kept values; anything else is a choice.
- The file is `<id>.style-private.json` until the screen rates every text in it public.
- Importing downloads nothing by itself; the dialog offers a button per pack to fetch its missing files (`packs:fetch`). The lab's `style_import` only adds: a `replace` choice is refused and pointed at `pack_import_over`, which asks the user.
- **Presets**: a model preset can be made into a style (`fromPreset`, recorded in `Style.fromPreset`; Settings, Presets has "Make a style of it" / "Open its style"). Its picture part sets no picture workflow: one is picked for the style afterwards. Its saved wording is written nowhere: the answer names each block and the level it would belong to. The presets and their tab still work as before.

## Checks

On a scratch data folder with made-up data and stand-in services:

- `scripts/turndump.ts` plays a fixed run of made-up turns (an opening, turns sent as text, picture, video and first-and-last video, a second variant, a picture made again, a single shot and a trial) and writes everything sent to a text model and every graph sent to ComfyUI to one file, to show that a change sends exactly what it sent before.
- `scripts/stylestest.ts` (a chat carries a style), `scripts/pictureworkflowtest.ts` (pictures from any model, `style_create` and `style_write`), `scripts/layerstest.ts` (what each step is told), `scripts/stylepagetest.ts` (the page's calls), `scripts/stylefiletest.ts` (a style as a file), `scripts/stylemodelstest.ts` and `scripts/styleownstest.ts` (a style's models, its own values and the pinning at start).
