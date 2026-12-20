# Models that have worked well elsewhere

Scene Chat ships with no model of its own: every model field starts empty, and nothing is downloaded
for you. This page is what has worked for the people who built it, as a place to start. It is not a
default and not a requirement; newer models may well do better. The README links here, and the lab
reads it: it offers these as "worked well elsewhere", and checks first that a model fits your
graphics card and memory (list_models, disk_space) before it suggests a download.

## Text (writer and director)

At its first start the app takes the first model of OpenRouter's roleplay list, as OpenRouter lists
it that day, for both jobs, and asks whether to keep it (Settings → Story models). Any chat model
can do either job; the director has to answer in JSON, so a model that supports structured output
is the safer pick for it.

## Pictures: text to image

- **MOSS-Image.** It follows short, literal captions well, and its text encoder can also describe a
  picture. Set up like any other model: the lab writes a picture workflow for it (ComfyUI's own
  MOSS-Image templates are a good starting point), tries it and adopts it. Its edit LoRA makes a
  reference workflow for back and side views.

The app has no picture graph of its own: whatever model you pick, every picture is made by a picture
workflow that was adopted for it.

## Video: image to video

- **LTX 2.3.** It makes sound with the pictures in the same pass, and speech it is given in words comes
  out with the lips moving to it. Good LoRA support. Set up as an adopted video workflow (Settings →
  Video, or the lab), from ComfyUI's own LTX 2.3 image-to-video template.

## How long things took

Measured on one PC: an NVIDIA GeForce RTX 4080 SUPER (16 GB) with 64 GB of memory, everything in
ComfyUI's fp8 or int8 files.

| What | Time |
| --- | --- |
| A picture (MOSS-Image, 1024 × 1024) | 13-16 seconds, the first one with loading the model |
| A five-second video clip (LTX 2.3, with its own sound) | about 50 seconds |
| A whole chat turn with a picture and a video (writing, picture, video, both models loaded in turn) | 45-90 seconds |

Memory (RAM) mattered more than the graphics card in a trial that held both back: with 16 GB of
memory the video took 80-105 seconds instead of 54, while an 8 GB graphics card added about a tenth.

The lab says times from these numbers, and from its own test renders once it has made them. A
language model's own idea of render times comes from other cards and older versions of the models:
asked from memory, it put a video at five to ten minutes.
