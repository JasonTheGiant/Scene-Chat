# Setting up Scene Chat

What Scene Chat needs, how to start it, the first run, and how to reach it from other devices.

## Requirements

Step-by-step setup guides for everything below are in [docs/guides](guides/README.md).

* **Windows 10 or 11.** Scene Chat is built for Windows. These parts are Windows-only: your API keys are encrypted with DPAPI for your Windows account; the launchers are `.cmd` files; the boot task (`scripts/boot-task.ps1`, Scene Chat starting before anyone signs in) is PowerShell and Task Scheduler; finding, starting and minimizing Comfy Desktop, and running its ComfyUI in the background, read Windows' own records; and the lab installs Ollama through winget. The server itself is plain Node and may start elsewhere (its data then goes to `~/.scene-chat`), but there the keys are saved unencrypted and the ComfyUI controls do nothing. Other systems are not tested.
* **Node.js 22.12 or newer** (with npm). The build tool needs 20.19 or 22.12 and up, and the server uses Node's built-in WebSocket client, which needs 22. [Guide](guides/nodejs.md).
* **ComfyUI** on a graphics card that runs the picture model you pick: Comfy Desktop or a plain install, reachable at `http://127.0.0.1:8188` unless you set another address. Keep it current: the workflows the lab writes use the nodes your ComfyUI has, and the text-encoder writer uses its `TextGenerateV2` node. Video needs a good deal more memory than pictures; [docs/recommendations.md](recommendations.md) says what mattered most. [Guide](guides/comfyui.md).
* **Keys to bring:**
  * An **OpenRouter** key, for the writer, the director, the caption writer, the picture check and the lab. Or a **local model server** (Ollama, LM Studio, llama.cpp and the like) for every text job, and no OpenRouter key at all; the picture check and the lab's web search use OpenRouter only. Guides: [OpenRouter](guides/openrouter.md), [a local model server](guides/local-models.md).
  * Optional: an **ElevenLabs** key, to have replies read aloud (a voice workflow in ComfyUI can do it instead). [Guide](guides/elevenlabs.md).
  * Optional: a **Civitai** API token, for the lab's downloads from Civitai. [Guide](guides/civitai.md).

## What is not included

* **No models.** No text, picture, video, voice or sound model ships with the app, and nothing is downloaded for you. Every model field starts empty. [docs/recommendations.md](recommendations.md) lists what has worked well elsewhere, as a place to start; the lab reads it too.
* **No workflows.** The app has no ComfyUI graph of its own, for pictures, video, voice or sound. It runs the graphs the lab finds or writes, tests and adopts for the models you pick (see [Lab](lab.md)).
* **No characters, persona or story rules.** The ground rules are empty, there is no alternate, no tag and no ruleset, and the screen has no criteria until you write them (see [Content](using.md#content)).

## Run

Start ComfyUI, then double-click **`Scene Chat.cmd`**: it installs the packages the first time, builds the web app, starts the server and opens `http://localhost:5180`. Close its window to stop Scene Chat. Or:

```
npm install      # first time only
npm start        # build the web app + run the server (port 5180)
npm run dev      # live mode: UI hot-reloads, server restarts on edits (UI on port 5173)
```

ComfyUI: start Comfy Desktop (or click the power icon next to the ComfyUI status in the sidebar, once *Settings → Accounts & connections → ComfyUI* knows where it is). The server talks to ComfyUI at the address set there and uses the models ComfyUI already has, in the folders ComfyUI itself reports. Nothing is copied or moved.

Balances: under the ComfyUI status the sidebar says what your accounts have left, one row per service that has a key: OpenRouter's credits in dollars, ElevenLabs' credits for the period. A number turns amber when it is running low (under $5, or under 5,000 credits) and red when nearly nothing is left. It is read again a few seconds after a reply or a line read aloud, and every two minutes while the app is open. Hover for what was bought, what went today and when the period starts over; a click opens the account page.

## First run

1. **Keys.** With no OpenRouter key and no local model server, Settings opens on *Accounts & connections*. Paste your OpenRouter key (and the ElevenLabs key and Civitai token if you have them), or give the address of a local model server (see [Local models](local-models.md)). Keys are encrypted for your Windows account with DPAPI and stay on the desktop; browsers never receive them. How to get them: [docs/guides](guides/README.md).
2. **Writer and director.** At a start with neither set, the app takes the first model of OpenRouter's roleplay list for both and asks you once whether to keep it, with its price. *Choose another* opens *Settings → Story models*. The list's order is OpenRouter's, not a recommendation. Offline, both stay empty and the next start tries again.
3. **Pictures.** Ask the lab to set up pictures (the setup checklist on Home has a button for it): it looks at what this PC can hold, picks a model with you, downloads it, writes a picture workflow for it, tries it and adopts it. *Settings → Pictures* then shows the workflow in use and what it takes (its model file, add-ons, sampling values). Until a picture workflow is in place, a picture is refused with a line that says so. A second, optional *reference workflow* builds a picture on a reference picture: it is what a character's back and side views are made with.
4. **Video, voice and sound** are off until the lab adopts a workflow for each (Settings → Video, Settings → Voice & sound show what is in use).
5. **Your rules**, when you want them: ground rules, an alternate, and what you count as private (see [Content](using.md#content)).

## Other devices

**Settings → Phone & other devices** shows the network address, a QR code and the access key.

* **Phone:** scan the QR code. It opens Scene Chat and signs the device in. Optionally, use the browser menu → *Add to Home screen*.
* **Anything else:** open the address and type the access key once.

This PC never needs the key. Other devices keep it in a cookie. Without the key, a device gets nothing but the sign-in screen: no API, chats or media. The key lives in `library/access.json`; delete that file and restart to issue a new one (which signs out every device).

Phones only allow audio after a tap, so the first tap anywhere unlocks voice auto-play for that visit. Windows must allow Node.js on *private* networks (it asks the first time).

Guides: [a phone at home](guides/phone-at-home.md) (the firewall prompt included), [away from home with Tailscale](guides/tailscale.md), [starting with Windows](guides/start-with-windows.md).

## Notifications

When a reply is done and no device has its chat on screen, the devices that have notifications on are told, also with the browser closed or the phone locked. "Done" is the whole of it: the text, and the picture and the video when the reply has them, so a reply sent with a video notifies once, when the video is there. A video or picture you asked for by hand notifies the same way. Nothing is sent for something you stopped yourself, or while the chat is visible on any device. A tap on the notification opens the chat. It says which character and that the reply is ready, never the reply itself; the name can be left out too (**Settings → Notifications**).

**While a reply is being made** there is a notification too, and it stays: it says what the reply is doing (writing, directing, rendering its picture, making its video) and how far that is, with a bar in its text. It changes in place without a sound, a few times a minute at most, and the notification that says the reply is ready takes its place. A device that has the app on screen is not sent it; put the app away mid-reply and it appears. Switch it off under **Settings → Notifications** (*While a reply is being made*) to get only the last one.

**Opening the app clears its notifications** on that device, whether you tapped one or opened the app some other way.

The lab notifies the same way when it hands a turn back: it has finished, it has a question for you, it paused at its step limit, or it broke off with an error, and no device has that lab session on screen.

Settings → Notifications also lists what became of the last notifications: sent and to how many devices, or not sent and why (the chat was on screen, and where; no device has notifications on; switched off). The list starts anew when Scene Chat is restarted.

**On this PC** (opened as `localhost`): Settings → Notifications → *Turn on notifications in this browser*.

**On a phone or another computer** there are two steps first, because a browser gives notifications only to a page it reached over https with a certificate it trusts, and the app's address on your network is plain http:

Scene Chat makes its own certificate authority for this (no account, nothing sent anywhere), limited to addresses of a home network. A device is told once to trust it, then opens Scene Chat at its https address (`https://<this PC>:5443`). Settings → Notifications shows both as QR codes; the steps for Android and iPhone are in [docs/guides/phone-notifications.md](guides/phone-notifications.md).

What it needs while it runs: this PC online (a notification travels through the browser maker's push service, encrypted so that only your device can read it), and the phone online, anywhere. If the PC's address on the network changes, the app makes itself a new server certificate at its next start; the device keeps trusting it. The https port is set with `SCENECHAT_HTTPS_PORT` (0 turns https off).
