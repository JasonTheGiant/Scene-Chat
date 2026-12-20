# Install Node.js

Scene Chat's server is a Node.js program, so Node.js (with npm, the tool that fetches Scene Chat's packages) has to be on this PC before Scene Chat can start.

_Checked on 2026-12-17._

1. Open Node.js's download page: [nodejs.org/en/download](https://nodejs.org/en/download).
2. Choose **Windows** and the **LTS** version (the long-term support one). Any version from **22.12** up works.
3. Download the **Windows Installer** (the `.msi` file) and run it. The default choices are right: they include npm.
4. Check it: open a **new** Terminal window and type `node -v`. It should print `v22.12.0` or a higher number. `npm -v` should print a number too.
5. Start Scene Chat: double-click **`Scene Chat.cmd`** in Scene Chat's folder. The first start fetches its packages, which takes a minute or two.

Next: [install ComfyUI](comfyui.md), then [get an OpenRouter key](openrouter.md) or [use a model server on this PC](local-models.md).

<details>
<summary>More detail: "node is not recognized", or an older version</summary>

- **"node is not recognized"**: a Terminal window that was open before the install does not know about Node.js yet. Close it and open a new one. If it still fails, sign out of Windows and back in, or restart the PC.
- **An older Node.js is already installed** (`node -v` prints something below `v22.12.0`): run the new installer; it replaces the old version. If you use a version manager (a program that keeps several Node.js versions side by side), switch to version 22.12 or newer there instead.
- **"Tools for Native Modules"**: the installer may offer to install extra build tools. Scene Chat does not need them; you can leave the box empty.

</details>

<details>
<summary>More detail: why this version</summary>

The tool that builds Scene Chat's web pages needs Node.js 20.19, or 22.12 and up, and the server uses Node's built-in WebSocket client (how it listens to ComfyUI), which needs version 22. So 22.12 is the lowest version that runs everything.

npm comes with Node.js. Scene Chat's launcher uses it the first time to fetch the packages the app is built from (into a `node_modules` folder next to it). Nothing is installed elsewhere on the PC.

</details>
