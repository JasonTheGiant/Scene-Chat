# The screen: what moderated readers are handed

Some readers of the library must not be shown what the user keeps private:

- **the engineer**: a coding assistant that works on the app, when it has to look at real chats, pictures or lab sessions to scope a change;
- **a moderated lab model**: an orchestrator whose provider filters what it reads and writes.

The screen is the one place that decides what those readers are handed. The user always sees everything, and the story models (writer, director, caption writer) are not readers of the screen: they are sent what a turn needs.

The rule is the same for both readers: **a text, a picture or a video is handed over only once it is rated public.** Anything rated private, anything that has no rating yet, and anything of a character or chat the user hid arrives as `{"withheld": "private" | "unrated" | "hidden", "characters": n}`. Everything that is not content is always handed over: ids, counts, sizes, times, states, token counts, prices, providers, and the names of models, workflows and files.

## What is private

The app holds no criteria of its own: what is private is the user's to say (Settings → Public & private, "What is private"; or with the lab, whose `private_set` tool proposes the wording and saves it on the user's yes). Their words are kept in `<library>/screen/criteria-private.json` (`ScreenCriteria` in `src/shared/screen.ts`, read and written by `src/server/screencriteria.ts`), which the audit API never serves and no lab tool reads.

- **Not said yet** (`unset`, how the app starts): nothing is rated, so nothing is public, and a moderated reader is handed no content at all. The audit call `status` says `criteria: "unset"`.
- **Private when…** (`set`): sets of the user's own wording, each with a question asked of every text, yes/no questions asked of every picture, and terms. The page shows one set; the file and the code take any number, and a text or a picture is private when any set says so.
- **Nothing** (`everything`): everything is public without a call. The user's own tags and what an alternate marked private makes still count.

A rating by the decision model holds only under the questions it answered: it carries their hash (`c`), and one made under other wording counts as none, so what was rated is rated again after a change. The user's tags and an alternate's hold whatever the criteria. Terms are not part of the hash: a text that holds one is private whatever is on record. The status gives the criteria as counts only (`asks: {text, picture, terms}`), never their words.

The engineer's word for what the screen withholds is therefore not "adult content" but "what the user keeps private": whatever their criteria say.

## Ratings

A rating is `public` or `private` (an old line or tag saved as `sfw` or `nsfw` is read as `public` or `private`, `asRating` in `src/shared/screen.ts`), and it belongs to a piece of content by its hash (a text: its trimmed characters; a picture or a video: its bytes). The ratings are in `<library>/screen/ratings.jsonl`, one line each: the hash, the rating, who gave it, when. The file holds no content.

Because a rating goes by content, it cannot go stale: an edited rule block is a new text with no rating, and a re-rendered picture is a new file. Nothing has to be read by a person or an assistant to be tagged. The names of the files follow from the ratings (see "File names" below).

Who rates (`ratedBy`):

| by | what |
| --- | --- |
| `words` | A text that holds one of the user's terms. Private at once, without a call. |
| `model` | The decision model (Settings → Story models → "Checked by", or the one named under the screen's Advanced). Asked the user's questions: for a text, each set's question about a text; for a picture, each set's questions about a picture. How sure it is of a yes, at the limit (25% by default) or above for any question: private. A refusal to answer counts as private. A call that fails leaves no rating, and is tried again later. |
| `direction` | A picture or a video made as an alternate marked private (`AlternateSpec.private`). Private at once, without a call. |
| `style` | A picture or a video made in a style marked private (`Style.privacy`). Private at once, without a call. The chat of such a style is private whole: the gate withholds every text of it as private without asking (`gate.privateChatIds`), the audit API refuses its media as private, and its file is named `-private`. A style marked public is a label only: everything of it is still checked. |
| `frames` | A video, by six frames taken evenly along it, its last one among them (its first is the picture it was made from). Any one private makes the video private. What happens between two of them is not looked at. |
| `picture` | A video whose picture is private is private without looking at its frames. |
| `owner` | The user's own tag from the scene panel or, for a character's picture, the character editor. It is never overwritten. |
| `everything` | The user counts nothing as private: public without a call (not kept in the ledger). |

Only the decision model's answer makes a text public (or the user's word that nothing is private). Terms can only make things private. They are whole words, capitals aside, and one that ends in `*` takes any ending; a text is read also with its symbol letters made plain (circled, fullwidth, script) and its joined words taken apart (`soft_focus`, `softFocus`, `soft/focus`).

Not content, and handed over without a rating: figures (digits with the punctuation of numbers, dates and sizes) and a mark or two by itself. Anything else without letters is content like any text: emoji, symbols, letters written as symbols, morse, a drawing made of punctuation.

A picture that moves (a GIF, an animated WebP or PNG) is not rated, because the decision model is shown one frame of it. It stays withheld unless the user tags it.

### When things are rated

With **Tag what each turn makes** on (Settings → Public & private → Tagging), a turn's picture, video and texts are rated in the background as they are finished. A turn never waits for a rating. In order, for a video turn: the picture is finished with no rating (withheld) → the decision model says public (handed over) → the video is finished with no rating (withheld) → its last frame is private, so the video is private (withheld).

With it off, things are rated when a reader asks for them: the audit API's `wait` and `sweep`, and a moderated lab model's own feed.

Ratings are not part of a turn's record of calls and costs. What they cost is on the screen's status line in Settings and in the audit API's `status`.

### In the pages

- The scene panel has a **Screen** section: the tag of the picture and the video in view, who gave it, and the user's own tag in its place (Automatic / Set by you: Public / Set by you: Private). Chat messages show no tags.
- The scene panel and the character editor have the hide switches: **Hide from moderated models** (which hides from the engineer too) and, in live mode only, **Hide from the engineer**. Hiding a character hides every chat with them.
- The character editor lists the character's own pictures (thumbnail, reference, turned views, the persona's pictures with it) under the switches, each with its tag, who gave it, the checking model's highest yes to the user's questions, and the user's own tag. The engineer reads the same list with the call `chars:pictures`.
- Both have **What the checking model said**, for the user alone: for the turn in view or the character, each picture and video with the answer to every question asked about it (the ledger keeps them as `q`; an older rating may have only its highest answer), and the texts that are over the limit, the five surest, each with where it stands, how it begins and its percentage. Opening it asks for whatever is not rated yet. It quotes the user's texts, so it is the ordinary call `screen:said` and not a call of the audit API, and no lab tool reads it.

## File names

Someone who lists the library's folders should be able to tell which files to leave closed without opening any. So the app keeps what is not known to be public under names that end in `-private`, and a name without the suffix means that everything in the file is rated public. "Not known to be public" is the same three cases as everywhere: rated private, not rated yet, hidden by the user.

| what | public | otherwise |
| --- | --- | --- |
| Rule blocks the lab rewrote | `rules.json` | `rules-private.json` |
| Tags and rulesets | `rulesets.json` | `rulesets-private.json` |
| Model packs | `packs.json` | `packs-private.json` |
| The logs of changes to those three | `…-history.jsonl` | `…-history-private.jsonl` |
| The lab's notes, line by line | `notes.md` | `notes-private.md` |
| The user's brief | `brief.md` | `brief-private.md` |
| A character card | `character.json` | `character-private.json` |
| A chat | `chat.json` | `chat-private.json` |
| A lab session and its summary | `session.json`, `summary.json` | `session-private.json`, `summary-private.json` |
| A saved trial of the lab | `trials/<name>.json` | `trials/<name>-private.json` |
| A style written to a file | `styles/<id>.style.json` | `styles/<id>.style-private.json` |

The three stores at the top are divided entry by entry: a block rated public is in `rules.json`, the block beside it that is not is in `rules-private.json`. A card, a chat, a session, a saved trial and a style file are one file each, which has one of the two names; a chat counts as public only when its texts and every picture and video on its record are.

Nothing in the app goes by these names. Every store reads its two files as one (`src/server/privatefiles.ts`), so the pages and the lab's tools see one store, and the lab is not told about any of it. The names are kept right by the app (`src/server/screenfiles.ts`): a thing is written under the name it belongs under, and when ratings come in, what has become public moves to the plain name by itself. A rule block the lab has just written is therefore in `rules-private.json` for the moment it takes to rate it. With "Tag what each turn makes" on, what the lab writes into these stores is rated as it is written; with it off, it stays under the `-private` names until a `sweep`.

Not named this way: pictures and videos (a chat's record names them by path), saved workflows and pack files for sharing (the lab's tools go by their names; a style file is named by rating although it holds pack files, because it is the one thing in its folder and holds the style's own rules), and tickets (rewritten into neutral language when they are filed).

Older versions used the suffix `-nsfw`. Such names are renamed once: at a start, every file and folder of the data folder whose name ends in `-nsfw` is renamed to `-private` (deepest first; one whose new name is taken is left as it is), and `library/private-names.json` records that it was done (`migrateNames` in `src/server/privatefiles.ts`; the log gives counts only). The readers still find an old `-nsfw` file when neither other name is there, and the next write moves it.

## The gate

`src/server/gate.ts` goes through any value the app holds and returns what a reader may have of it:

- Numbers, booleans and null pass.
- Every string is content, and passes only when rated public. The exception is an identifier: one token (no spaces) under a key known to hold identifiers (`id`, `status`, `model`, `file`, `trial`, `image`, …), in which every word is one of the app's own (`running`, `repo_search`, `img-007.png`; hex digits and numbers are not words). The app's own words are in `src/server/screenvocab.ts`, which `scripts/screenvocab.ts` writes from the source's identifiers. A token with any other word in it is content again and waits for its rating: the name of a model or a model file, a label, a sentence joined by underscores.
- In a list under such a key, the short names are rated together as one text when three of them are not the app's own, so that a sentence cannot arrive word by word.
- A key is handed over on the same condition (no spaces, only the app's own words, or digits). A key that is a text of its own (a record kept by a title or a tag) is content, and arrives as `withheld-key-n` until it is rated public.
- An object that names a hidden character or chat by its id is hidden with everything in it; its ids and numbers remain. A branch of a chat (`forkedFrom`) is hidden with the chat it was made from, also when that chat is hidden later.
- A string that is itself JSON (the lab's tool arguments and results) is opened and gone through value by value.

A text is never cut into: it passes whole or not at all (long texts are rated in pieces, and one private piece makes the whole text private).

## The audit API (for the engineer)

Served in live mode only (`npm run dev` sets `SCENECHAT_DEV=1`), and only to this machine (loopback).

```
GET  /api/audit                      the list of calls
POST /api/audit/call/<name>          body: { "args": [...], "wait": seconds }
GET  /api/audit/media/<path>         a picture or video file, when rated public (403 private or hidden, 409 not rated);
                                     a 403 private says who tagged it (ratedBy) and, for the checking model, how sure it was (p)
                                     whose file it is goes by the folder the file is really in; a path with ".." is refused
```

An answer is `{ "result": ..., "screen": { "withheld": { private, unrated, hidden }, "rating": n } }`. `wait` holds the answer back for up to that many seconds while what is unrated in it is rated.

**Reading.** The app's own read calls, through the gate: `chars:list`, `chats:list`, `chats:get`, `turn:flow`, `turn:recipes`, `settings:get`, `rules:list`, `rulesets:get`, `styles:list` (the styles a chat can be in: their numbers at once, an id of the app's own words such as `default` at once, a name, a sentence, a tag, a model or workflow name once rated, like a ruleset's tag; `sweep` with `rules` asks for them to be rated), `packs:list` (picture packs among them), `packs:families` (the families of models with their packs and their own text of a block; texts once rated), `styles:rules (styleId, step?)` (what each step of a turn in a style is told, level by level: the steps, the levels (`level` is read as an identifier), one-word modes, lengths and whether each text is told at once; the texts, block and ruleset names, a mode of two words and a style's name once rated; there is no write of a style or a family through the audit API), `styles:files` (the style files in the folder of style files: sizes at once; a file name or a style's id at once when it is made of the app's own words (`default.style.json`), else once rated, like the style's name) and `styles:check (file)` (what a style file would do here: states, counts, lengths and choices of one word at once; the style's name, its rules' wording, the notes, conflicts and what it leaves out once rated; `sweep` with `rules` reads the folder with the library), `picture:workflows` (the adopted picture workflows: whether each takes a model and add-ons and its placeholders at once, its name, description, model file names and the values kept with it once rated, like a video workflow's; `sweep` with `names` asks for them to be rated), `lab:sessions`, `lab:get`, `lab:setup`, `lab:trialCard (sessionId, trialId)` (the card of a lab trial: ids, counts, times, costs and tags arrive, its label, plan, texts and model names once rated; a trial made from a hidden chat is hidden whole, and a blind trial whose labels are not back is the card the user sees, with nothing that tells its tiles apart) and the rest of the list `help` returns. `file` reads a text file of the library folder or of `.lab` through the gate. `status` says how the screen stands.

**Playing.** The engineer changes only what it made itself:

- `chats:create (characterId, styleId?)` starts a chat (in the style given, else the character's default, else the app's), `chats:setStyle (chatId, styleId | null)` puts one of the engineer's chats in a style, and `chats:fork (chatId, messageId)` branches one of the user's: the branch is the engineer's, the user's chat is not changed. In its own chats the engineer sends messages, regenerates, renders pictures and makes videos with the app's own calls (`turn:send`, `turn:regenerate`, `image:rerender`, `video:make`, …). These are real turns on the user's accounts and graphics card.
- `lab:create` opens a lab session, and `lab:send (sessionId, text)` writes to the orchestrator as the engineer.
- The orchestrator can make test chats of its own (`character_create`, `chat_start`, `chat_say` in `src/lab/testchats.ts`, listed in `<lab>/made.json`): only with characters it made, never in the user's chats. A chat it made in a lab session the engineer opened counts as the engineer's, so the engineer can stop or delete its turns.
- `wait ({ chat | lab, seconds })` waits until that chat or session has nothing under way and what it holds is rated.
- `mine` lists what the engineer made (`<library>/screen/engineer.json`).

A call on a chat or lab session of the user's that would change it is refused, and so is any call that is not on the list. A chat the engineer made is closed to it as well once the user hides it. An id is taken as the app writes it: capitals and small letters are the same id (folders on Windows do not tell them apart), and an id that is a path is refused.

**`sweep (scope)`** asks for everything of a scope (`rules`, `characters`, `chats`, `lab`, `names`, `all`) that has no rating yet to be rated in the background. `names` is the names of models, model files and workflows in the settings and the lists. This is how a library with unrated content gets its tags: the decision model reads it, nobody else does.

### The engineer and the orchestrator

A message the engineer sends with `lab:send` reaches the orchestrator marked as the engineer's, with what that means: the engineer is a moderated reader, the orchestrator may read and work with anything as usual, but its reply passes the screen. A reply that is not rated public is not handed to the engineer; the orchestrator is told so and asked to say it again without the content (at most twice). The user reads all of it in the lab chat, with a notice where a reply was held back. The engineer cannot answer a question that waits for the user's yes or no to deleting something.

What the user hid from the engineer is no part of such a turn either: a tool call that names a hidden character or chat is not run, and in a tool's answer the entries of a hidden character or chat reach the orchestrator as hidden (`hiddenFeed` in `src/lab/screenfeed.ts`). Nothing else is kept from the orchestrator. Without this it could read what is hidden and hand the engineer a clean summary.

## A moderated lab model

With **Screen what a moderated lab model reads** on, a lab turn on a model that its provider moderates (the service's listing says so; a model that cannot be looked up counts as moderated; a local model never does) goes through `src/lab/screenfeed.ts`:

- The conversation is screened each time it is sent, never as it is stored: tool answers value by value, messages paragraph by paragraph, pictures by their file's rating. What the model wrote itself, and the descriptions of its tools, are sent as they are.
- The user's brief, the lab's notes and the ticket list in its instructions are screened likewise.
- The model is told about the screen in its instructions.
- A tool call that names a character or chat hidden from moderated models is not run.
- The user gets one notice a turn when something was withheld.

A lab model that is not moderated is sent everything, whatever the switch says. Switching the model of a session changes at once what is sent, because the session itself keeps everything.

## What the screen does not cover

- The story models and the lab's clerk and vision helpers: they are sent what their job needs.
- An assistant that reads the files on disk directly. The screen is an API to use instead of that, not a lock on the folder.
- The user's terms and the limit err toward withholding: harmless texts are withheld now and then. The user's own tag settles a picture or a video; a text gets a new rating when its wording changes.
- Content written as numbers (character codes), and a sentence put together from the app's own words only: numbers and the app's identifiers are handed over by design. Neither happens by accident.
- A video between the frames that are looked at.
- What the orchestrator says about something hidden from its memory of the session (a turn of the user's in the same session that read it). Its calls and their answers are covered, its own earlier words are not.

The gaps a stress test found, and their fixes, are checked in `scripts/screentest.ts` under "the gaps the stress test found".

## Checked by

The orchestrator reads the app's source through its own tools (`src/lab/repo.ts`). Files written for a coding assistant (`CLAUDE.md`, `AGENTS.md`, `.claude/`) are left out of what it is shown.

`scripts/screentest.ts`, on a scratch data folder with a made-up decision service, orchestrator and ComfyUI:

```
SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5287 npx tsx scripts/screentest.ts
```
