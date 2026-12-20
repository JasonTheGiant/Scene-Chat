<h1 align="center">Scene Chat</h1>

<p align="center">
  <b>Character chat with a director, a camera and your own graphics card.</b><br>
  An AI writer tells the story, a director keeps track of the scene, and your own ComfyUI draws it: pictures, video and voice.<br>
  It runs on your Windows PC, and you can use it from any browser on your network.
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-e9508b">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-a36cf5">
  <img alt="Node.js 22.12 or newer" src="https://img.shields.io/badge/Node.js-22.12%2B-58a0f7">
  <img alt="Renders with ComfyUI" src="https://img.shields.io/badge/renders%20with-ComfyUI-35c2c9">
</p>

<p align="center">
  <img src="docs/media/chat.gif" width="100%" alt="A made-up cyberpunk chat in Scene Chat. The player types a line and sends it as a video turn. Juno's reply streams in, her picture renders, then her video, which plays in the chat and then full screen: she fires at a drone over a rainy night market and runs.">
</p>

<p align="center"><sub>A made-up story, recorded on the app with stand-in services and sped up. The picture and the video were made beforehand by local models in ComfyUI; yours come from the models you set up.</sub></p>

## What it does

- **Every reply has a crew.** A writer model writes the reply. A director reads it and keeps the scene, the story's memory and the next shot. Your ComfyUI draws the moment and can make it move.
- **Pictures, video and voice on your own PC.** You choose the models. None ship with the app, and nothing downloads on its own.
- **A lab that does the model work with you.** Ask in plain words ("set up anime pictures") and it finds, downloads, tests and sets up models, asking before anything big.
- **You decide what's private.** In your own words, say what counts as private, and moderated readers never get it.
- **Any screen at home.** Run it on your PC and use it from your phone, tablet or laptop, with notifications when a reply is ready.
- **Bring your characters.** Import Tavern-format cards (PNG or JSON), or have a whole card written from one line.

## Every reply has a crew

<p align="center"><img src="docs/media/crew.gif" width="100%" alt="Animated: You, Writer, Director, Prompter and ComfyUI light up in turn, each with a short line about its job."></p>

You write a line. The **writer** answers in character and the reply streams in. The **director** then reads the reply and brings the scene up to date: where you are, who is there, the mood, what the story should remember, and what the character looks like right now. It also plans the shot: who is in frame, where the camera stands and which way they face. An optional **prompter** turns that shot into a caption the picture model understands, and **ComfyUI** draws it on your graphics card.

Each of those jobs is a model you pick. It can be an online model through OpenRouter, a model on your own PC (Ollama, LM Studio, llama.cpp…), or ComfyUI's own text encoder.

<p align="center"><img src="docs/media/send.svg" width="100%" alt="Three ways to send: text only, with a picture, or with a video, where the picture shows how the reply begins and the video plays out the rest."></p>

- **Direct** a turn when you want something specific: out of character, say what the reply should do and what the picture or video should show. Leave a box empty and the crew decides.
- **First & last**: give a video a start and an end picture, and the video model fills in the motion between them.
- **Regenerate** everything, only the text or only the picture. **Branch** from any earlier message, **continue** a reply, and **extend** a video clip by clip.
- **1PV / 2PV / 3PV**: shoot from your own eyes, from beside you, or with both of you in frame.
- **Characters stay recognisable.** A reference picture's description anchors the face and build in every scene, and the chat tracks outfit changes as they happen.
- **Replies read aloud** by ElevenLabs or by a voice model in ComfyUI, and a video can get sound from a sound model.

More: [Using Scene Chat](docs/using.md).

## The lab: a workshop for models

<p align="center"><img src="docs/media/lab-intro.gif" width="100%" alt="Animated: You ask in plain words, the lab finds and tests models, the models are judged, and the engineer gets a ticket when the app itself must change."></p>

Setting up image and video models is fiddly: the right files, the right folders, the right numbers. The **lab** is an assistant that does that work with you, in a chat of its own. It runs on a model you choose that can call tools, online or local.

- It **finds** models on Hugging Face and Civitai, and reads model pages and the web.
- It **downloads** in the background (safetensors only, from Hugging Face and Civitai), and checks disk space before it starts.
- It **tests**: it renders, looks at its own test pictures and frames, and compares runs side by side. You can mark any result yourself, and your verdict outranks its own.
- It **sets up** what works (picture and video workflows, LoRAs, sampler settings, a local text model through Ollama), and tells you what it changed and what it was before. What you use now is its baseline: a replacement has to be shown at least as good before it recommends it.
- It **asks** before large downloads, and it never deletes anything without your yes. Every turn shows what it cost.

<p align="center"><img src="docs/media/lab.gif" width="100%" alt="A lab session: asked for a fast video model, the lab searches the web, sums up what fits the PC in a table, and asks before downloading."></p>

It can also look into a turn of your chat that came out wrong ("I expected A and got B"), re-run it in the lab with one thing changed, and rewrite the wording the picture and video models are given. It never edits your chat. When the app's code itself would need to change, it files a ticket for whoever works on the code.

More: [The lab](docs/lab.md).

## Public or private: you decide

<p align="center"><img src="docs/media/private.gif" width="100%" alt="Animated: an eye opens for Public, when every reader is handed the content, and closes for Private, when moderated readers are told it was withheld."></p>

Scene Chat holds no opinion of what your stories may contain. That is yours to write, in your own library:

- **Ground rules**: one block every story model reads, saying what stories may hold and how plainly they are told. Empty until you write it.
- **Public and private**: say in your own words what counts as private. Readers outside your chat, such as a lab model whose provider moderates what it reads, are handed only what is rated public. Everything else arrives as "withheld". Until you say what's private, nothing is handed over at all.
- **Alternates**: a second way of making pictures and videos, used when a condition you write holds, so you can keep some content away from models or services you don't want handling it.
- **Floors**, fixed in code: everyone depicted is an adult, and no real, identifiable person is depicted.

You always see everything. A **Private** switch blanks private content on a device when you'd rather it didn't show there.

More: [Content](docs/using.md#content), [the screen in detail](docs/screen.md).

## Your rules, your styles

<p align="center"><img src="docs/media/rules.svg" width="100%" alt="Layers of what the models are told, from general to specific: floors, ground rules, style, tags, character, this chat."></p>

- **Rules** (left pane) shows everything the models are told, layer by layer, and each picture or video model gets wording of its own.
- **Tags** describe a kind of story or a kind of moment. The director judges a moment tag turn by turn, and its **ruleset** adds wording, LoRAs or a video workflow just for those turns.
- **Styles** bundle a picture model, video models and their own rules into one setup. A chat is in one style and can switch, and a style can be written to a file and shared.
- **Presets and packs** carry a model setup to another PC, with every file's hash and where to download it.

More: [Rules and styles](docs/using.md#rules-and-styles), [docs/styles.md](docs/styles.md).

## Runs on your PC, plays on any screen

<p align="center"><img src="docs/media/architecture.svg" width="100%" alt="Your Windows PC runs Scene Chat, ComfyUI and optional local text models. Phones, tablets and other computers connect with a browser. OpenRouter and ElevenLabs are optional online services."></p>

The server, your library, your keys and ComfyUI all live on one Windows PC. Any browser on your network is a thin client: text streams in, pictures preview live while they render, and videos and audio stream from the PC. Scan a QR code in Settings to sign in a phone. Away from home, [Tailscale](docs/guides/tailscale.md) gets you in. Notifications tell your phone when a reply is ready, even while it's locked.

<p align="center"><img src="docs/media/phones.png" width="100%" alt="Three phone screens: the chat, the scene panel with the scene and memory, and the slide-out pane with the chat list."></p>

Layouts adapt to phones, tablets, foldables (book and tabletop postures) and desktops.

## Quick start

**You need**

- **Windows 10 or 11** and **[Node.js 22.12+](docs/guides/nodejs.md)**
- **[ComfyUI](docs/guides/comfyui.md)** on a graphics card that runs the picture model you pick. Video needs considerably more memory than pictures; see [what worked well](docs/recommendations.md).
- An **[OpenRouter](docs/guides/openrouter.md)** key for the text models, **or** a [local model server](docs/guides/local-models.md) for all of them
- Optional: an [ElevenLabs](docs/guides/elevenlabs.md) key for voice, and a [Civitai](docs/guides/civitai.md) token for the lab's downloads

**Run it**

```
git clone https://github.com/JasonTheGiant/Scene-Chat.git
cd Scene-Chat
```

Start ComfyUI, then double-click **`Scene Chat.cmd`**. The first time, it installs the packages, then it builds the app, starts the server and opens `http://localhost:5180`. Or from a terminal:

```
npm install      # first time only
npm start        # build the web app and run the server on port 5180
```

**First run**

1. Paste your OpenRouter key, or point the app at a local model server. Keys are encrypted for your Windows account and never leave the PC.
2. The app picks a writer and a director for you and asks once whether to keep them.
3. Ask the lab to set up a picture model that fits your PC: it writes, tests and adopts a workflow for it. Pictures, video, voice and sound each stay off until the lab sets up a workflow for them.

The full walkthrough: [Setting up Scene Chat](docs/setup.md). Step-by-step guides for every service: [docs/guides](docs/guides/README.md).

## What is not included

- **No models.** No text, picture, video, voice or sound model ships with the app, and nothing downloads by itself. [docs/recommendations.md](docs/recommendations.md) lists what has worked well, as a place to start.
- **No characters, persona or story rules.** You write your own, or import cards.

## Documentation

| Read | For |
|---|---|
| [Setting up](docs/setup.md) | Requirements, running, the first run, phones and other devices, notifications |
| [Using Scene Chat](docs/using.md) | How a turn is made, video, voice, characters and continuity, rules and styles, presets, content |
| [The lab](docs/lab.md) | What the lab can do, its tools, downloads, disk space, what it may change |
| [Local models](docs/local-models.md) | Running the writer, the director and the lab on your own hardware |
| [Reference](docs/reference.md) | Data folder, environment variables, defaults, live development, code map |
| [Architecture](docs/architecture.md) | How the parts work, for anyone changing the code |
| [Guides](docs/guides/README.md) | Step by step: Node.js, ComfyUI, OpenRouter, ElevenLabs, Civitai, phones, Tailscale, starting with Windows |

## Credits

Thanks to the ComfyUI project, on which every picture, video and sound here is rendered.

## License

MIT. See [LICENSE](LICENSE).
