# Local models


Every job a language model does here can be done by a model on your own hardware: the director, the writer, the caption writer, and in the Lab the orchestrator and its helpers. There are two kinds, and both stand at the top of every model list.

**ComfyUI's text encoder** (`comfy:<file>`, marked **ComfyUI**). A picture model comes with a language model of its own, the text encoder that reads the captions, and ComfyUI can have it write. The app does this with the text encoder the picture workflow loads, when ComfyUI's `TextGenerateV2` node can run it (some, such as MOSS-Image's Qwen encoder, also take pictures). It is in the model lists whenever ComfyUI is running: nothing to install, nothing to set.

**A model server** (`local:<name>`, marked **local**): Ollama, LM Studio, llama.cpp and the like, running any model you download. The rest of this section is about setting one up; the Lab can do it for you with Ollama ("set up Ollama with a model for the writer").

Which kind for which job:

| | ComfyUI's text encoder | A model server | OpenRouter |
|---|---|---|---|
| To set up | nothing | the program, a model, a long enough context | a key |
| Cost | none | none | per token |
| Which model | the one your picture model comes with (small) | any you download: larger, tuned for stories | the strongest there are |
| Graphics card | none of its own: the picture model keeps it loaded | takes turns with ComfyUI: a turn with a picture loads both | not used |
| A reply | appears in one piece when it is finished | streams in as it is written | streams in |
| While a picture or video renders | waits (it is in ComfyUI's queue) | waits for the card, or shares it | carries on |
| Calls tools (runs the Lab) | no | yes, with a model that does | yes |
| Your text | stays on the PC | stays on the PC | goes to the provider |

In practice: ComfyUI's text encoder is the easy first choice for the caption writer and the director, and worth trying as writer to see whether its prose is enough for you. A model server is for a writer of your own choosing and for running the Lab locally. OpenRouter is for the strongest models, and for keeping text flowing while long videos render. Each job has its own model, so they mix.

Setting up a model server:

* Run one that speaks the OpenAI API: Ollama, LM Studio (start its server under Developer), llama.cpp's server, KoboldCpp, text-generation-webui and others. For Ollama the Lab does it: it installs Ollama through winget, starts it, connects it here, fetches the model you agree on, and gives it a context long enough for the app.
* **Settings → Accounts & connections → A model server on this PC**: enter the server's address, or press **Find** to look at the usual ports on the desktop. The line under it says what answered and how many models it has.
* The server's models then stand at the top of every model list, marked **local** and named `local:<name>`. Where the server says so (LM Studio and Ollama do), the list shows each model's context length and whether it calls tools and takes images.
* No OpenRouter key is needed when every model you picked is a local one. The two can be mixed: a local writer with an OpenRouter director, say.
* **One graphics card.** Most cards cannot hold a local text model and ComfyUI's picture model at once. With *It uses the same graphics card as ComfyUI* on (the default), each makes room for the other: before a local model is called, ComfyUI frees its memory; before ComfyUI renders, the local model is unloaded (LM Studio and Ollama can be told to; with another server, set it to unload by itself). Each handover costs a model load, so a turn with a picture is slower than with OpenRouter. Turn the setting off when the model runs on another machine, another card or the processor.
* **Context length matters.** The director's instructions with a card and the conversation come to many thousand tokens. A model loaded with less context than that drops the start of them without an error, and then directs badly. Load it with 16k or more, and lower *How far back it reads* (Settings → Writing) if you must. Ollama loads a model with 4k on a card under 24 GB unless told otherwise; the model list marks such a model, and the Lab's `ollama_pull` makes a variant of it with 16k (the same weights under a second name), which is the one to pick.
* A model that reasons (in a `reasoning` field, or inside `<think>` tags) has its reasoning kept apart from its answer, and shown under **directing** for the director.
* A server that needs a key (TabbyAPI, a remote box): *Server key* in the same section.
