# Install ComfyUI

Scene Chat does not draw pictures, videos or sound itself: it sends that work to ComfyUI, a free program on this PC that runs the models on your graphics card.

_Checked on 2026-12-17._

1. Download **Comfy Desktop**, the easiest way to get ComfyUI: [comfy.org/download](https://comfy.org/download) → **Download Desktop**.
2. Run the installer and open Comfy Desktop. On the screen **Install ComfyUI on this PC**, check the choices, accept the terms and press **Install**. Wait until its card says **Running**.
3. In Scene Chat, open **Settings → Accounts & connections → ComfyUI**. It should say **Connected**. If it says **Not running**, see "Scene Chat cannot find ComfyUI" below.
4. So Scene Chat can start ComfyUI for you: under **Comfy Desktop on this PC** press **Find**, then turn on **Start it by itself**, and press **Save**.
5. Models: put model files in ComfyUI's models folders (see below), or ask the Lab to fetch them. Then press **Read its models again**. Which models to start with: [what has worked well](../recommendations.md).
6. Keep ComfyUI up to date (see below): Scene Chat uses some of its newer parts.

Official guide: [Install Comfy Desktop](https://docs.comfy.org/installation/desktop/install).

<details>
<summary>More detail: Scene Chat cannot find ComfyUI</summary>

Scene Chat talks to ComfyUI at an address (its URL), by default `http://127.0.0.1:8188`. You see and change it in **Settings → Accounts & connections → ComfyUI** under **Where it is**.

- **ComfyUI is not started**: open Comfy Desktop (or the portable version's launcher) and wait until it has finished starting.
- **ComfyUI uses another port** (the number after the colon): the portable version uses 8188, which is Scene Chat's default; Comfy Desktop can use another one (its older versions used 8000). ComfyUI prints its address when it starts, in a line like `To see the GUI go to: http://127.0.0.1:8188`; in Comfy Desktop that is in the build's logs. A port set by hand is under the build's **Startup arguments** (`--port`). Put the same address in **Where it is** and press **Save**.
- **ComfyUI runs on another PC**: give that PC's address, and start ComfyUI there with `--listen` so it accepts connections from the network.

</details>

<details>
<summary>More detail: where model files go</summary>

ComfyUI keeps models in a `models` folder with one subfolder per kind of file. Scene Chat uses whatever ComfyUI reports, in the folders ComfyUI itself reports; it copies and moves nothing. The kinds a picture model usually comes as:

| Kind of file | Subfolder |
|---|---|
| A whole picture model in one file (checkpoint) | `checkpoints` |
| The picture model itself, without the rest (diffusion model) | `diffusion_models` |
| The model that reads the prompt (text encoder) | `text_encoders` |
| The model that turns the result into pixels (VAE) | `vae` |
| Small add-ons that change a style or a look (LoRAs) | `loras` |

Where the `models` folder is:

- **Comfy Desktop**: in its shared folder, `%LOCALAPPDATA%\Comfy-Desktop\ComfyUI-Shared\models` (older installs: `%USERPROFILE%\ComfyUI-Shared\models`). A build's **Folders** tab lists every models folder it uses and can add others. See [Comfy Desktop's settings](https://docs.comfy.org/installation/desktop/usage/settings) and [build folders](https://docs.comfy.org/installation/desktop/usage/build-folders).
- **Portable version**: `ComfyUI\models` inside the folder you unpacked. To keep models elsewhere, ComfyUI reads an `extra_model_paths.yaml` file in its `ComfyUI` folder.

After adding files, press **Read its models again** in **Settings → Accounts & connections → ComfyUI** (or restart ComfyUI), and they appear in Scene Chat's lists.

The Lab can find and download model files for you (from Civitai and Hugging Face), into the folders ComfyUI reports. For downloads that need an account, see [the Civitai guide](civitai.md).

</details>

<details>
<summary>More detail: keeping ComfyUI up to date</summary>

The workflows the lab writes use the nodes your ComfyUI has, newer models need newer nodes, and one of Scene Chat's writers uses a newer ComfyUI node, so an old ComfyUI may lack parts a model or Scene Chat needs.

- **Comfy Desktop**: the program itself updates with **Check for Updates** in its menu; the ComfyUI inside a build is updated from that build's **Update** tab.
- **Portable version**: run `update_comfyui_stable.bat` (or `update_comfyui.bat` for the newest) in its `update` folder.

Official guide: [Update ComfyUI](https://docs.comfy.org/installation/update_comfyui).

</details>

<details>
<summary>More detail: the portable version instead of Comfy Desktop</summary>

The portable version is a folder you unpack and start with a double-click, with no installer.

1. Download the package for your graphics card from [ComfyUI's portable guide](https://docs.comfy.org/installation/comfyui_portable_windows) and unpack it with 7-Zip.
2. Start it with the launcher for your card (for example `run_nvidia_gpu.bat`). Keep its window open: closing it stops ComfyUI.
3. It listens at `http://127.0.0.1:8188`, which is what Scene Chat expects.

Scene Chat's **Start** button and **Start it by itself** start Comfy Desktop, or ComfyUI in the background with a command you give it (**How Scene Chat starts it** → **In the background**, then **The command**). With the portable version you can write the command there yourself, or start ComfyUI by hand before Scene Chat.

</details>

<details>
<summary>More detail: ComfyUI with no window, before anyone signs in</summary>

With **How Scene Chat starts it** set to **In the background**, Scene Chat starts the ComfyUI that Comfy Desktop installed (same models and folders) with no window, so it also works while the PC waits at the Windows sign-in screen. **Fill in from Comfy Desktop** writes the command for you. Comfy Desktop still opens as usual; while it is open, Scene Chat uses its ComfyUI and starts none of its own. What ComfyUI prints then goes to `comfyui-background.log` in Scene Chat's data folder.

To have all of this start when the PC starts, see [Start Scene Chat with Windows](start-with-windows.md).

</details>

<details>
<summary>More detail: graphics card and memory</summary>

Pictures need a graphics card that can run the picture model you pick, and video needs a good deal more memory than pictures. Comfy Desktop recommends a dedicated NVIDIA or AMD card. [What has worked well](../recommendations.md) says what mattered most.

</details>
