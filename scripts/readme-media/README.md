# Recording the README's media

The GIFs in `docs/media` are recorded from the app itself, on a scratch data folder with a made-up story and stand-in services: no real model, ComfyUI or account is used while recording. The picture and the video in `chat.gif` were rendered beforehand in a real chat and are handed to the stand-in ComfyUI as files. The SVG diagrams in `docs/media` are written by hand.

You need Node.js, Python with Pillow and NumPy, and Microsoft Edge.

1. **Fill a scratch folder and start the stand-ins.** The folder's path must contain `scratchpad`. The script prints the chat ids (`juno=<id>` among them) and `READY`, then keeps the stand-ins running. `SCENECHAT_DEMO_MEDIA` is a folder with `picture.png` and `video.mp4`, which the stand-in ComfyUI gives back for every picture and video; without it they are one-pixel stand-ins:

   ```
   SCENECHAT_DATA=<…/scratchpad/readme-data> SCENECHAT_DEMO_MEDIA=<folder> npx tsx scripts/readme-media/demo.ts 5291 5292
   ```

   Juno's chat is recorded in the second person: set it with `chats:setPov` (`POST /api/call/chats:setPov` with `{"args": ["<id>", "second"]}`) before recording.

2. **Build the web app and start a server on that folder**, pointed at the stand-ins:

   ```
   npx vite build
   SCENECHAT_DATA=<same folder> PORT=5199 HOST=127.0.0.1 SCENECHAT_HTTPS_PORT=0 SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5292 npx tsx src/server/index.ts
   ```

3. **Start headless Edge** with a debugging port, on a profile of its own:

   ```
   msedge --headless=new --remote-debugging-port=9333 --user-data-dir=<a scratch folder> --hide-scrollbars --window-size=1280,800 http://127.0.0.1:5199/
   ```

4. **Record** (from a working folder: frames go to `frames/`), then build each GIF:

   ```
   node rec-headline.mjs <Juno's chat id>     # a video turn: typing, the reply, the picture, the video, full screen
   python splice.py frames/headline <folder>/video.mp4   # lays the clip's own frames over the full-screen part
   python makegif.py frames/headline chat.gif --width 960 --hold-last 1500 --clip-colors 48
   node rec-chat.mjs <Talia's chat id>        # a text turn: typing, sending, the reply streaming in
   node rec-lab.mjs                           # a lab turn: web search, a table, a question
   node rec-welcome.mjs <any chat id>         # the three pages of the first start, cropped to the card
   python makegif.py frames/lab lab.gif --hold-last 3500
   python loopfind.py frames/welcome0 1.0 2.5 3.0 7.6     # prints a seamless start and end, in ms
   python makegif.py frames/welcome0 crew.gif --start-ms <start> --end-ms <end - 60> --hold-last 60
   ```

   `rec-headline.mjs` and `rec-chat.mjs` use up the chat's next scripted turn: fill a fresh folder to record again. Headless screenshots of a playing video come only a few a second, so `splice.py` (which needs PyAV) replaces the full-screen part with the clip's own frames, at the place `rec-headline.mjs` wrote to `clip.json`; `splice.py --blur 1.1` keeps a grainy clip from costing megabytes. `sheet.py` makes a contact sheet of a recording, to check it before building the GIF.

The phone picture (`phones.png`) is three screenshots at 390 × 844 (scale 2, mobile emulation) of the chat, the scene panel and the open chat list, set in frames with Pillow.
