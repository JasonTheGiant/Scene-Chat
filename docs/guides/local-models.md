# Use a model server on this PC

A model server is a program on this PC that runs language models you download, so the writing costs nothing and never leaves your PC, in place of [OpenRouter](openrouter.md) or beside it.

_Checked on 2026-12-17._

**The quick way:** if the Lab already has a model to work with (an OpenRouter key, for instance), open the Lab and ask it to "set up Ollama with a model for the writer". It installs Ollama, starts it, connects it to Scene Chat, fetches the model you agree on and sets it up with enough room to read (see "Context length" below).

**By hand:**

1. Install a model server. **Ollama**: [ollama.com/download](https://ollama.com/download). Or **LM Studio**: [lmstudio.ai](https://lmstudio.ai), then turn on its server under **Developer** → **Start server**.
2. Download a model in that program. Which ones have worked well: [recommendations](../recommendations.md).
3. Give it room to read: a **context length** of 16k (16,384 tokens) or more. In Ollama: its settings, the context length slider. In LM Studio: the model's load settings.
4. In Scene Chat: **Settings → Accounts & connections → A model server on this PC**, press **Find** (or type its address). The line under it says what answered and how many models it has.
5. Press **Save**, then pick the models in **Settings → Story models**. They stand at the top of each list, marked **local**.

<details>
<summary>More detail: context length, and why 16k</summary>

A model reads everything it is given at once: the director's instructions, the character card and the conversation, which together come to many thousand tokens (pieces of words). A model loaded with less room than that (a shorter context length) quietly drops the beginning, with no error, and then writes and directs badly.

- **Ollama** gives a model 4k on a graphics card with less than 24 GB of memory unless told otherwise. Change it in the Ollama app's settings, or start Ollama with `OLLAMA_CONTEXT_LENGTH` set. Scene Chat's model list marks a model that has too little. When the Lab fetches a model, it makes a copy of it with 16k (the same files under a second name, ending in `-16k`): pick that one.
- **LM Studio** lets you set the context length when a model is loaded, and keep it as that model's default.
- If a model cannot have more, lower **How far back it reads** in **Settings → Writing**.

Official pages: [Ollama's context length](https://docs.ollama.com/context-length), [LM Studio's per-model defaults](https://lmstudio.ai/docs/app/advanced/per-model).

</details>

<details>
<summary>More detail: one graphics card for two programs</summary>

Most graphics cards cannot hold a language model and ComfyUI's picture model at once. With **It uses the same graphics card as ComfyUI** on (the default), the two take turns: before the language model is called, ComfyUI frees its memory, and before ComfyUI draws, the language model is unloaded (Ollama and LM Studio can be told to; another server should be set to unload by itself). Each handover costs a moment, so a turn with a picture is slower than with OpenRouter.

Turn it off when the model server runs on another machine, another card, or the processor.

</details>

<details>
<summary>More detail: other servers, keys and addresses</summary>

Any server that speaks the OpenAI API works: llama.cpp's server, KoboldCpp, text-generation-webui and others. **Find** looks at the usual addresses on this PC: `http://127.0.0.1:1234` (LM Studio), `:11434` (Ollama), `:8080`, `:5001` and `:5000`. For any other, type the address as this PC sees it.

A server that asks for a key (on another machine, for instance) takes it under **Server key** in the same section.

Where the server says so (LM Studio and Ollama do), the model list shows each model's context length, and whether it can use tools and read pictures. The Lab needs a model that can use tools.

</details>

<details>
<summary>More detail: what stays on OpenRouter, and the option with no setup</summary>

- **No OpenRouter key is needed** when every model you pick is local. The two mix: a local writer with an OpenRouter director, for instance. The picture check and the Lab's web search use OpenRouter only.
- **ComfyUI's own text encoder**: a picture model comes with a small language model that reads the prompts, and Scene Chat can have ComfyUI write with the one your picture workflow loads (when ComfyUI's text generation node supports it). It is in the model lists (marked **ComfyUI**) whenever ComfyUI is running, with nothing to install. A reply from it appears in one piece when finished.
- **Ollama with no Lab**: if the Lab cannot install it (it uses winget, Windows' package manager), install it from [ollama.com/download](https://ollama.com/download); nothing else is needed after that.

</details>
