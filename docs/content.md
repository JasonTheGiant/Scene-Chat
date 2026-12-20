# Content: ground rules, floors and alternates

Scene Chat holds no definition of what a story may contain. What the stories hold, how plainly they are
told, which kinds of picture are made another way and what counts as private are the user's to write, in
their own library. The app ships with no ground rules and no alternate. Four things in the code carry it:

- **Ground rules**: a rule block every story model reads, empty by default.
- **Floors**: a few fixed lines that hold whatever the ground rules say, and cannot be changed.
- **Alternates**: a second path for making pictures and videos, taken when a condition the user writes holds.
- **The screen**: rates texts, pictures and videos **Public** or **Private** by the user's own criteria, for readers outside the chat ([screen.md](screen.md)).

Beyond the floors the app filters nothing of its own: nothing the user types and nothing a model writes is
changed or held back. A limit can only come from the model the user picked or the service that runs it.

## Ground rules

The rule block `ground.rules` (Settings → Writing, "Write ground rules", which opens it on the Rules
page). It is for what holds in every story: what it may contain and how plainly it is told, so that
models neither soften nor add limits of their own.

Every story model gets it after its own instructions: the writer, the director, the caption writer, the
motion and video steps, the sound steps, the checks and the card assistant
(`withFrame` and `contentFrame` in `src/server/prompts.ts`). Empty, nothing is sent in its place but the
floors.

## Floors

The floors live in `src/server/floors.ts`. They are not settings, rule blocks or library data, and no
page or lab tool changes them.

### Text floors

- `FLOORS` follows the ground rules in every story model's instructions: everyone depicted is an adult
  and is presented as one; no real, identifiable person is depicted, named as a likeness or imitated.
- `CAPTION_FLOOR` (`prompts.ts`) closes every caption and motion prompt's rules: every person in the
  picture is an adult and is described as one, and no real person is depicted.
- `SOUND_FLOOR` (`prompts.ts`) closes the sound rules: everyone heard is an adult and sounds like one,
  and no real person's voice is asked for or imitated.
- The lab's operator prompt (`src/lab/session.ts`) states the same two rules, and the lab's Civitai
  lookups refuse a model or picture flagged as depicting a real person or a minor
  (`src/lab/civitai.ts`). Adult models on Civitai are searched only when the lab setting
  `civitaiAdult` is on (off by default).

The caption and sound floors stand after the rule blocks a pack, the user or the lab may rewrite, so no
rewrite replaces them.

### The negative floor

`NEGATIVE_FLOOR` is a short list of plain terms for children and minors. `withNegativeFloor` appends it to
every negative prompt the app sends to ComfyUI, after the user's and the style's terms: the built-in
picture graph (`comfy.ts`), adopted picture workflows (`pictures.ts`) and video workflows (`video.ts`).

A negative prompt is a nudge, not a guarantee: a model sampled at CFG 1 leaves it out entirely. The
negative floor adds to the text floors and never stands in for them.

### Floor not applied

A workflow whose graph has no `{{negative}}` placeholder cannot be given a negative prompt, the floor
included. `negativeFloorNote` says so in one line: the workflow's record carries it as `noNegative`
(picture and video workflow lists), and the lab is told when it puts such a workflow on a video profile
(`set_video`), together with how to fix it (put `{{negative}}` as the text of the node that encodes the
negative prompt, where the model takes one). The text floors still hold in what the app writes for it.

## Alternates

An alternate is a kind of picture the user defines, which the app then makes another way. The type and
its helpers are in `src/shared/alternates.ts`.

### What one is

An alternate is a tag of the ruleset library (`RuleTag`) with `alternate` set beside its `when`:

| Field | Meaning |
|---|---|
| `name` | Lower case, like every tag. Never a key the director already answers (`DIRECTOR_IMAGE_KEYS`), never `standard`, never starting with `video`. |
| `when` (required) | The condition, in plain words, that has to be true of a picture for it to be made this way. |
| `video` | The condition for a video, from the picture's instant to the end of the reply. Empty: the picture's condition, holding at the picture's instant or coming to hold before the reply ends. |
| `otherwise` | A line for the writer of a standard video's motion: what it keeps to so that it does not turn into the alternate on its way. |
| `private` | Its pictures and videos are private at once, without asking the checking model. |
| `check` | A yes/no question about a finished picture, for the picture check: yes when it looks like the alternate. |

### The "when" condition

For every turn with a picture, the director answers each alternate as a key named after it:
`image.<name>` for the picture, `image.video_<name>` for a turn sent with video, and `image.last.<name>`
for a last picture. The decision lines come from the alternate's `when` and `video`
(`alternateDecisionLines`, `videoDecisionLines` in `prompts.ts`). The first alternate in the library's
order whose key is true is the picture's (`firstHolding`); none is the standard path, and the fact
`standard` holds (`@when standard`). With no alternate the director is asked no such key, and every
picture is standard.

An alternate is also a tag: `@when <name>` marks rule lines for its turns, and `@expect <name>=true` under
a rule of `director.extra` holds the director to it. The user can also pick the path by hand when
remaking a picture from its edited prompt (the scene panel's picker, shown only while an alternate exists).

### What it routes

| What | Standard path | A picture or video of an alternate |
|---|---|---|
| Picture models and add-ons | the style's, with what the rulesets of the turn's tags add | also what the rulesets of its tag add (a model, add-ons, wording) |
| Negative | `comfy.standardNegative` ("Never draw in a standard picture") | `comfy.alternateNegatives[name]`, in its place |
| Caption wording | `caption.standard` of the picture model | `caption.alternate` (`@when <name>` inside tells several apart) |
| Video profile | the style's video model | `video.byAlternate[name]`: its own workflow, numbers and model, which may be another checkpoint; left empty, the standard profile makes its videos |
| Screen | rated like anything else | private at once, if `private` is on |
| Picture check | - | its `check` question, asked as point `alternate_<name>` |

A video is of the picture's alternate, or, for a standard picture, of the alternate its video key names.
A style names its models itself, including one video model per alternate ([styles.md](styles.md)); a
ruleset of an alternate's tag never swaps the style's checkpoint. Shots can be marked for one alternate:
such a shot is offered only while that alternate exists.

### Any number underneath, one on the page

The library, the director, the settings and the styles take any number of alternates, keyed by name.
The Rules page (section "Alternate", calls `alternates:save` and `alternates:remove`) shows one and offers
no "add". Tests define two where several matter, so the unexposed capability keeps working.

### Editable by the lab

The lab makes and changes alternates the way the user does: `alternate_set` and `alternate_remove`; the
path negatives through `set_app_settings` (`standardNegative`, `alternateNegatives`); an alternate's video
profile through `set_video` or `pack_use` with its name as the slot; its caption wording with
`rules_write`. `ruleset_tag` refuses an alternate and points to `alternate_set`. The lab's `alternates`
guide (`src/lab/guides.ts`) says what the mechanism is and what it is for, without examples, and tells
the lab to make or change one only when the user asks for it or agrees to it.

### What it is for

The user decides which models and services handle which of their content. An alternate sends a kind of
picture to the models chosen for it and keeps it from the ones that were not, and, marked private, out of
what readers outside the chat are handed. It routes the making of pictures and videos only: the director
reads every turn to answer the condition, the writer writes every reply and the caption writer writes the
alternate's captions too. Content to be kept from a text model is kept from it by not making that model
the writer, the director or the caption writer.

## The screen: Public and Private

The screen rates every text, picture and video **Public** or **Private** by criteria the user writes
(`library/screen/criteria-private.json`, `src/server/screencriteria.ts`). Until the user says what is
private, nothing is rated and nothing is handed to an outside reader. Private and unrated content is
withheld by the audit API and from a moderated lab model, blanked on a device whose switch hides
private content, and kept in files and folders with a `-private` suffix (old `-nsfw` names are renamed once
at start). An alternate marked `private` puts its media on record as private without a check.
[screen.md](screen.md) has the detail.
