# Start Scene Chat with Windows

Scene Chat runs only while its window is open, so to reach it from a phone at any time, even while the PC waits at the Windows sign-in screen, Windows has to start it by itself: a boot task (a task in Windows' Task Scheduler) does that.

_Checked on 2026-12-17._

1. Optional, so ComfyUI starts too: in **Settings → Accounts & connections → ComfyUI**, set **How Scene Chat starts it** to **In the background**, press **Fill in from Comfy Desktop**, turn on **Start it by itself**, and press **Save**.
2. Open Scene Chat's folder in File Explorer, right-click an empty spot and choose **Open in Terminal**.
3. Type `powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1` and press Enter.
4. Windows asks for administrator rights: press **Yes**. A new window opens and goes on there.
5. Type your Windows password in Windows' own dialog (the password, not a PIN). Windows' Task Scheduler keeps it; Scene Chat never sees it.
6. It asks whether to stop the Scene Chat that is running now and start it from the task, to check it works: type `y` and press Enter. Wait for "Done".
7. From now on, open Scene Chat on this PC at `http://localhost:5173`, and scan the QR code in **Settings → Phone & other devices** again on your phone (the port has changed, see below).

<details>
<summary>More detail: what the task does</summary>

- It starts Scene Chat 30 seconds after Windows starts (so the network, and [Tailscale](tailscale.md) if you use it, come first), as you, with no window, before anyone signs in. If Scene Chat fails, it is started again, up to 3 times.
- It starts Scene Chat in **live mode**, the mode for working on Scene Chat's own code (the same as `Scene Chat (live).cmd`). Pages then come on port **5173** instead of 5180, which is why the addresses and QR codes change. Https for notifications stays on port 5443. A bookmark or Home screen icon at port 5180 may still open, but it shows the version built the last time `Scene Chat.cmd` ran, or a note that the web app is not built: replace it with one at 5173.
- What Scene Chat prints goes to `live-console.log` in Scene Chat's folder (the start before is kept as `live-console.old.log`).
- It replaces a Startup shortcut, if there was one, so Scene Chat is not started twice.

</details>

<details>
<summary>More detail: ComfyUI and the boot task</summary>

- With **In the background** and **Start it by itself** (step 1), Scene Chat starts ComfyUI when it starts, with no window, so pictures work while no one is signed in. What ComfyUI prints goes to `comfyui-background.log` in Scene Chat's data folder.
- With **Comfy Desktop** instead, ComfyUI needs someone signed in (it has a window), so pictures wait until you sign in and it is started.
- Stopping Scene Chat does not stop a ComfyUI it started in the background.
- Comfy Desktop still opens as usual. While it is open, Scene Chat uses its ComfyUI and starts none of its own.

More in [the ComfyUI guide](comfyui.md).

</details>

<details>
<summary>More detail: check it, restart it, undo it</summary>

Run these in a Terminal in Scene Chat's folder, like step 3:

| What | Command | Administrator rights |
|---|---|---|
| What it is doing | `powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1 -Status` | no |
| Start Scene Chat again | `powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1 -Restart` | no |
| Remove the task | `powershell -ExecutionPolicy Bypass -File scripts\boot-task.ps1 -Remove` | yes |

**Removing** the task does not stop the Scene Chat that is running (it stops at the next restart), and it puts a shortcut in your Startup folder instead, so Scene Chat then starts when you sign in, with no window and no browser. To stop that too, press Windows key + R, type `shell:startup`, press Enter, and delete the **Scene Chat** shortcut there.

</details>

<details>
<summary>More detail: things to know</summary>

- **You changed your Windows password**: run step 3 again, or the task can no longer start.
- **Why your password**: a task that starts before anyone signs in runs as you only with it, and Scene Chat needs to run as you to read its saved keys and its certificate (they are encrypted for your Windows account).
- **Opening Scene Chat while the task runs**: double-click `Scene Chat (live).cmd`; it only opens the browser. `Scene Chat.cmd` would try to start a second Scene Chat.
- **No "Open in Terminal"** (Windows 10): hold Shift, right-click an empty spot in the folder, and choose **Open PowerShell window here**.
- **Another data folder**: the script reads `SCENECHAT_DATA` like Scene Chat does.

</details>
