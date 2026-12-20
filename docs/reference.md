# Reference

Where the data lives, environment variables, defaults, live development and a map of the code.

## Data folder

Everything the app keeps is in `%APPDATA%\Scene Chat` (on other systems `~/.scene-chat`); *Data folder* at the foot of Settings opens it on the desktop. Set `SCENECHAT_DATA` to put it elsewhere (the boot task script reads it too).

| What | Where (in the data folder) |
|---|---|
| Characters, chats, pictures, videos, audio, settings | `library\` |
| API keys / device access key | `library\keys.json` (DPAPI) · `library\access.json` |
| One chat | `library\chats\<id>\chat.json` + `images\*.png` + `videos\*.mp4` (an extended video also keeps its parts) + `audio\*.mp3` |
| Adopted workflows | `library\workflows\<name>.json` (video), `library\picture-workflows\` |
| Rule blocks, tags and rulesets, packs, styles | `library\rules.json`, `rulesets.json`, `packs.json`, `styles.json`, each with a `-history.jsonl` change log |
| The screen's criteria and ratings | `library\screen\` |
| Lab sessions, notes, brief | `lab\` |
| Packs and styles written to files for sharing | `packs\`, `styles\` |
| The app's certificate authority and https certificate | `tls\` |
| Renders inside ComfyUI | `PreviewImage` → Comfy's temp folder only (no duplicates in `output/`). A video is saved to `output/` by its workflow and removed from there once the app has it |

A file whose content is not known to be public is kept under a name ending in `-private` (`chat-private.json`, `rules-private.json`); see [docs/screen.md](screen.md). Nothing the app makes goes into the repository, apart from the lab's change requests and proven graphs in `.lab\` (git-ignored) and the logs of live mode.

## Environment variables

None is needed. The ones the code reads:

| Variable | What it does |
|---|---|
| `SCENECHAT_DATA` | The data folder, in place of `%APPDATA%\Scene Chat`. |
| `PORT` | The server's port (default 5180). |
| `HOST` | The address the server listens on (default `0.0.0.0`: every interface, so other devices on your network reach it; `127.0.0.1` keeps it to this PC). |
| `SCENECHAT_HTTPS_PORT` | The https port phones need for notifications (default 5443; `0` turns https off). |
| `SCENECHAT_OPENROUTER_BASE` | OpenRouter's API base URL, for a proxy or a stand-in service. |
| `SCENECHAT_ELEVEN_BASE` | ElevenLabs' API base URL, likewise. |
| `HF_ENDPOINT` | A Hugging Face mirror for the lab, as Hugging Face's own tools read it. |
| `CIVITAI_TOKEN` | A Civitai token for the lab, in place of the saved one. |
| `OLLAMA_MODELS` | Where Ollama keeps its models, as Ollama reads it (the lab's disk accounting looks there). |
| `SCENECHAT_UI_PORT`, `SCENECHAT_DEV` | Set by live mode (`npm run dev`): the port of the UI, and that the server runs in live mode, which serves the audit API (see [Content](using.md#content)) and shows the engineer's switches. |
| `SCENECHAT_CIVITAI_BASE` | For tests: points the lab's Civitai calls at a stand-in service. |

## Defaults worth knowing

* **No model is set.** The writer, the director, the caption writer, the decision model, the picture and reference workflows with their files, and the video, voice and sound workflows all start empty; the writer and director are picked at the first start as described under [First run](setup.md#first-run). Each model picker shows price and whether the model supports structured output.
* **Sampling**, for a picture workflow that takes it from Settings, starts at ComfyUI's own defaults: 20 steps, CFG 8, `euler` / `normal`. These are not a model's values: set those under *What this model needs* (below), or let the lab.
* **Pictures**: size 1 MP, portrait, 1PV, live preview on; the negative prompts are empty (the negative floor is always appended). Whether a reply has a picture is not a setting: the send button you press says it, turn by turn.
* **Writing**: writer temperature 0.9, director 0.6, up to 900 tokens a reply, the last 40 messages read, reply length medium.
* **Image prompts**: written by the director in the same call by default. With **Settings → Story models → A separate caption writer** on, the director writes only a short shot brief, and the chosen model writes the full caption (and reference/thumbnail captions) in parallel with the reply, from the card, the chat's look, the coloured outfit list and the scene.
* **Video**: off until a workflow is adopted. The numbers start at those common for a 480p, 16 fps model (5 s clips, 0.4 MP), a new video one clip long, high quality twice as long.
* **Content**: no ground rules, no alternate, no tags or rulesets; the screen's criteria are *not said yet* and nothing is rated as it is made.
* **Lab**: 40 steps and 24 renders a turn, downloads up to 12 GB a file, Civitai's adult models and pictures left out.
* **What a model needs.** Some settings belong to a model, not to taste, and the app keeps them with the model so they are there whenever it is used. A diffusion model can have its own steps, CFG, sampler and scheduler (Settings → Pictures → *What this model needs*): they replace the general sampler settings for pictures rendered with that model, so a distilled model renders as it was made to. A LoRA can have the strength it is meant for and its trigger words (*What these LoRAs need*): they are filled in whenever that LoRA is added to a list. A video workflow keeps its clip length, frame rate, frame and size steps, frame size and negative prompt: picking the workflow in Settings → Video brings them back. The lab records all three from a model's page and its own tests.

## Live development

`Scene Chat (live).cmd` (or `npm run dev`) runs the server in watch mode and the UI on Vite's dev server (port 5173, also reachable from your phone). UI edits hot-reload in every open browser; server edits restart the backend. The backend restarts only when the content of a file it loads has changed (`node scripts/dev.mjs --files` lists them), and each restart is written to `live-restarts.log` with its time and the files that caused it. Started by the boot task (`scripts/boot-task.ps1`, which sets Scene Chat up to start with Windows, before anyone signs in), live mode writes its output to `live-console.log` instead of a window.

## Code map

| File | Role |
|---|---|
| [src/server/prompts.ts](../src/server/prompts.ts) | Director + writer prompts, the default caption rules, the ground rules block, director JSON schema/parser. **Tune the storytelling here.** |
| [src/server/pipeline.ts](../src/server/pipeline.ts) | Turn orchestration, swipes, scene snapshots, image + voice jobs |
| [src/server/comfy.ts](../src/server/comfy.ts) | Talking to ComfyUI: queue, progress, uploads, model lists, the picture workflow's text encoder as a writer, starting ComfyUI |
| [src/server/pictures.ts](../src/server/pictures.ts) | Picture workflows: every picture, from any model, through a graph the lab adopted (and the reference workflow, for pictures built on a reference picture) |
| [src/server/floors.ts](../src/server/floors.ts) · [src/shared/alternates.ts](../src/shared/alternates.ts) | The floors · alternates |
| [src/server/ratings.ts](../src/server/ratings.ts) · [screencriteria.ts](../src/server/screencriteria.ts) · [audit.ts](../src/server/audit.ts) | The screen: ratings, your criteria, the audit API |
| [src/server/rules.ts](../src/server/rules.ts) · [rulesets.ts](../src/server/rulesets.ts) · [styles.ts](../src/server/styles.ts) · [packs.ts](../src/server/packs.ts) | Rule blocks the lab can rewrite · tags and rulesets · styles · model packs |
| [src/server/firstpick.ts](../src/server/firstpick.ts) | The writer and director at the first start |
| [src/server/timing.ts](../src/server/timing.ts) | One progress bar: what each ComfyUI node and each stage of a job took the last time, and how far a run is by that |
| [src/server/presets.ts](../src/server/presets.ts) | Model presets: saving what is set, the file format and its checking, where each model file is on this PC, fetching the missing ones, applying |
| [src/server/video.ts](../src/server/video.ts) | The video stage: what the app fills into a video workflow, adopted workflows, frame size and frame count. No video model is named in the code |
| [src/server/eleven.ts](../src/server/eleven.ts) | TTS, narration filtering (all / skip actions / dialogue only), voices |
| [src/server/sound.ts](../src/server/sound.ts) | The sound stage: voice workflows (a reply read aloud by a model on this PC) and sound workflows for videos, what the app fills into each, adopted workflows. No sound model is named in the code |
| [src/server/openrouter.ts](../src/server/openrouter.ts) | Every call to a language model: chat completions (JSON + SSE streaming), reasoning kept apart from the answer, the model list. A model id says where it runs: OpenRouter, `local:` (a model server) or `comfy:` (ComfyUI's text encoder) |
| [src/server/decisions.ts](../src/server/decisions.ts) | Decision models (OpenRouter's Decisions API): the picture check and the screen's ratings |
| [src/server/local.ts](../src/server/local.ts) | Local model servers: the address, what the server has (LM Studio's and Ollama's own listings when it is one of them), and how a local model and ComfyUI take turns on one graphics card |
| [src/server/balances.ts](../src/server/balances.ts) | What the accounts the app pays from have left (OpenRouter, ElevenLabs), for the sidebar: one entry per service, read again after the app spent something there |
| [src/server/cards.ts](../src/server/cards.ts) | Import Tavern-format cards (PNG `chara`/`ccv3` chunks, or JSON) |
| [src/server/store.ts](../src/server/store.ts) | JSON file storage, the data folder, settings and their defaults, encrypted keys |
| [src/server/index.ts](../src/server/index.ts) | HTTP server: `/api/call/*`, uploads, `/media/*` (Range support), `/events` (SSE), the web app |
| [src/server/auth.ts](../src/server/auth.ts) · [secrets.ts](../src/server/secrets.ts) | LAN access key · DPAPI key storage |
| [src/server/notify.ts](../src/server/notify.ts) · [push.ts](../src/server/push.ts) · [tls.ts](../src/server/tls.ts) · [worker.ts](../src/server/worker.ts) | Notifications: when a reply is done and whether its chat is on screen · Web Push (encryption, the sender's key, the devices) · the app's own certificate authority and https · the service worker and manifest a browser is handed |
| [src/lab/](../src/lab/) | The lab: the orchestrator's session and tools, downloads, Civitai and Hugging Face, Ollama |
| [src/renderer/src/api.ts](../src/renderer/src/api.ts) | Browser client for the server |
| [src/renderer/src/](../src/renderer/src/) | React UI (gallery, chat, scene panel, editors, lab, rules, styles), responsive by layout tier |

[docs/architecture.md](architecture.md) is the full description of how the parts work.
