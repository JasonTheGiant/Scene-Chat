/**
 * The hint cards: the first time a view is opened, a short card says what it is for and what to try first
 * (components/Hint.tsx). Which have been seen is kept in the first-times record as `hint.<id>` (shared/onboarding.ts).
 */
export type HintAxis = 'chat' | 'models'

export interface HintDef {
  id: string
  /** Which answer of the first-start questions decides whether the card shows by itself. */
  axis: HintAxis
  /** A few words. */
  title: string
  /** One sentence, for someone experienced on this axis. */
  short: string
  /** Two to four plain sentences for a newcomer on this axis. */
  long: string
  /** One concrete thing to try first, as an instruction ("Press … to …"). Optional. */
  tryFirst?: string
  /** A setup guide to link (slug of docs/guides/<slug>.md): nodejs, comfyui, openrouter, local-models, elevenlabs, civitai, phone-at-home, phone-notifications, tailscale, start-with-windows. Optional. */
  guide?: string
  /** A request the card can put into the lab's message box (button "Ask the lab"), written as the user would type it. Optional; only where the lab really can do it. */
  lab?: string
  /** A card about a part of a view waits, when it would show by itself, until the card of its view (this id) has been seen: one card at a time. */
  after?: string
}

export const HINTS: HintDef[] = [
  // ---------------------------------------------------------------- the main views
  {
    id: 'home',
    axis: 'chat',
    title: 'Your characters',
    short: 'Import a character card, generate one from a prompt or create one by hand; click a card for their page and chats.',
    long: 'Each card here is a character you can chat with. Import card takes a character card from other chat apps (.png or .json). Generate writes a whole card from a sentence or two you give it, and Create starts an empty one. In a chat, a reply can come with a picture of the scene, drawn on this PC.',
    tryFirst: 'Press Generate, describe someone in a sentence, look the card over, then press Save.'
  },
  {
    id: 'chats',
    axis: 'chat',
    title: 'All your chats',
    short: 'Every chat with every character, most recent first; click a row to open it, the bin deletes it.',
    long: "Every chat you have is listed here, the most recent first, with whose it is and how its last message begins. Click a row to open it. A new chat starts on a character's page (New chat) or with the New chat button on their card. A branch from an earlier message is a new chat too; the original stays as it was."
  },
  {
    id: 'chat',
    axis: 'chat',
    title: 'Chatting with pictures',
    short: 'The arrow opens the ways to send (text, picture, video once set up); Direct steers a turn; the scene panel holds the scene.',
    long: 'Press the arrow and it opens into the ways to send: T for text only, the picture button for a picture of the scene, and a camera for a video once video is set up. The director, a second model, keeps track of the scene; the Scene panel button in the header shows it. Regenerate makes another version of a reply (a variant); the arrows under it switch between them.',
    tryFirst: 'Turn on Direct, under the send buttons, to say out of character what the next reply should show.'
  },
  {
    id: 'character',
    axis: 'chat',
    title: "A character's page",
    short: 'Their chats and their card; Edit opens the card, with the reference picture, voice and your own role with them.',
    long: "This page shows the character's chats and what is on their card. Edit opens the card. There, a reference picture (a plain, neutral picture of them) helps keep their look the same from scene to scene: write the Physical description, then press From description. Under You, with this character, you can have a different role in their chats; empty fields use your persona from Settings.",
    tryFirst: 'Press Edit, fill in Physical description, then press From description under Reference.'
  },
  {
    id: 'lab',
    axis: 'models',
    title: 'The lab: help with models',
    short: 'An assistant with tools that finds, downloads, tests and sets up models and workflows; on an online model every turn costs money.',
    long: 'The lab is an AI assistant (the orchestrator) that does the model work for you: it looks for picture and video models, downloads them into ComfyUI, makes test pictures, judges them and sets up what works. Ask in plain words, as in a chat. It asks before large downloads you did not ask for. On an OpenRouter model every step costs money, and each turn shows what it spent.',
    tryFirst: 'Send it a request in plain words, or press one of the examples below the heading.',
    lab: "What can this PC run? Look at my graphics card, my free disk space and what ComfyUI has, and tell me what you would set up first for pictures. Don't download anything yet."
  },
  {
    id: 'models',
    axis: 'models',
    title: 'Models on this PC',
    short: 'Every model file on this PC: what is in use, what is set aside, what nothing uses, and your Keep / May go marks.',
    long: 'A picture or a video is made by a set of files that work together: a main model (checkpoint) and its helpers, such as a prompt reader (text encoder) and a decoder (VAE). This page lists what is installed, what uses it and its size. Nothing is deleted here. Mark a file Keep and the lab never asks to delete it; May go lets it offer to.',
    tryFirst: 'Press Ask the lab on a set to learn what it is, what it is good at, what it needs.'
  },
  {
    id: 'rules',
    axis: 'models',
    title: 'What the models are told',
    short: "Your rules for every story, the alternate, tags and their rulesets, and each model's own rules; the more specific rule wins.",
    long: "Every reply, picture and video is made by a model following written instructions. This page keeps them, from general to specific: your own rules for every story at the top, then tags for kinds of story or moment with their rulesets (extra instructions for that kind), then each picture and video model's own rules. The lab writes most of this as it tests; ask it in plain words.",
    tryFirst: 'Write a line under For every story (say, "Never speak for me") and press Save.',
    lab: 'Help me write my ground rules: ask me what my stories may contain and how plainly they should be told, then save my answers as the ground rules.'
  },
  {
    id: 'styles',
    axis: 'models',
    title: "Styles: a chat's whole setup",
    short: "A style is a picture model, video models and their own rules; every chat is in one, switched in the chat's header.",
    long: "A style is one complete setup for how a chat's turns are made: its picture model, its video model and its own rules. Every chat is in one, switched in the chat's header, and a character can have a default style. The writer and director (the text models) are not part of a style. Duplicate a style to try a change without touching the original.",
    tryFirst: 'Open Default Public: it is made with what Settings has for pictures and video. Default Private is for what you keep private: everything of a chat in it is private at once.'
  },

  // ---------------------------------------------------------------- Settings
  {
    id: 'settings.writing',
    axis: 'chat',
    title: 'How replies read',
    short: 'Reply length, how far back the models read, the default style and kind of story, and the way to your rules.',
    long: 'Here you set how long a reply is and, under the fold, how many messages the models read back (more remembers more, and costs more per reply). Your own rules and the ground rules (what holds in every story) are kept on the Rules page; the links here open it. Changes in Settings apply only when you press Save at the bottom.',
    tryFirst: 'Pick a Reply length, then press Save.'
  },
  {
    id: 'settings.models',
    axis: 'models',
    title: 'Which models write',
    short: 'The writer and the director, each from OpenRouter or a model on this PC, a separate caption writer, and the picture check.',
    long: 'Two AI language models make every reply. The writer writes what the character says and does. The director works first: it keeps track of the scene and decides what the picture shows. At the first start one model was picked for both, as a starting point, not a recommendation. Any model can do either job, and the lists show what each costs.',
    guide: 'local-models'
  },
  {
    id: 'settings.persona',
    axis: 'chat',
    title: 'You in the stories',
    short: 'Your name and who you are in every story; add your appearance and a picture to be drawn into scenes.',
    long: 'This is you in every story: your name and a few lines on who you are, so characters know who they are talking to. To appear in pictures, fill in Your appearance and press Generate under Your picture (pictures have to be set up first); it keeps you looking the same in 3PV pictures, where both of you are shown. A character can give you another role in its editor.',
    tryFirst: 'Fill in Your name and About you, then press Save.'
  },
  {
    id: 'settings.images',
    axis: 'models',
    title: 'How pictures are made',
    short: 'Camera, shape and size of scene pictures, and the picture workflow that draws them.',
    long: "Pictures are drawn on this PC by ComfyUI with a picture model you choose; none comes with the app. A picture workflow is a ComfyUI recipe for one model: the easy way is to ask the lab to find a model that fits this PC, test it and set up its workflow. A second, optional workflow builds pictures on a character's reference picture (their back and side views, and scene pictures if you turn that on).",
    tryFirst: 'Press Ask the lab, then send the request it types into the lab.',
    guide: 'comfyui',
    lab: "Set up pictures for me. First ask me what kind of pictures I want (realistic, illustrated, anime or something else). Then find a picture model that fits this PC, check with me before downloading anything large, test it and set it up as the picture workflow."
  },
  {
    id: 'settings.video',
    axis: 'models',
    title: 'Setting pictures in motion',
    short: 'The video workflow that turns a picture into a few seconds of video, how long a new one is, and high quality; off until set.',
    long: 'A video is made from a scene picture: a video model on this PC, run by ComfyUI, sets it moving for a few seconds. None comes with the app, so video is off until a workflow (a ComfyUI recipe) is set up; the lab finds, tests and adopts one for you. Video takes far more graphics memory (VRAM) and time than pictures. Once set, a camera joins the send buttons.',
    tryFirst: 'Press Ask the lab, then send the request it types into the lab.',
    lab: "Set up video for me. First ask me what kind of videos I want and how long I'm willing to wait for one. Then find a video model that fits this PC's graphics card, check with me before downloading anything large, test it on a picture and adopt the workflow."
  },
  {
    id: 'settings.voice',
    axis: 'models',
    title: 'Replies read aloud',
    short: 'Who reads replies aloud (ElevenLabs online, or a speech model on this PC), what is read, and sound for videos.',
    long: "Replies can be read aloud, in a voice picked for each character. The simple way is ElevenLabs, an online service: add its key under Accounts & connections, then pick a voice under Voice (ElevenLabs) in each character's editor. Or the lab can set up a speech model on this PC, so nothing leaves it. Videos can get sound too, once the lab sets up a sound workflow.",
    tryFirst: "Add an ElevenLabs key under Accounts & connections, then pick a voice in a character's editor.",
    guide: 'elevenlabs'
  },
  {
    id: 'settings.presets',
    axis: 'models',
    title: 'Saved setups',
    short: 'Save the models and their settings under a name, switch between setups with Apply, and export or import them as files.',
    long: 'A preset is a snapshot of which models are set and their settings, under a name. Save one before you try something new, and Apply switches back to it. Export writes it to a file for someone else; Import a preset takes one and lists any model files you lack, with where to fetch them. Keys and your persona are never in it.',
    tryFirst: 'Type a name under Save what is set now, then press Save as preset.'
  },
  {
    id: 'settings.lab',
    axis: 'models',
    title: 'How the lab runs',
    short: 'The model that runs the lab, who looks at its test pictures, your standing brief, Civitai searches and the limits per turn.',
    long: 'The Orchestrator is the AI model that runs the lab. It must be able to use tools (tool calling), and a large online model does this far better than a small one. Your brief is what you always want from the lab, in your own words; it reads it every turn. The limits cap the steps, test renders and download size of one turn.',
    tryFirst: 'Check which Orchestrator was picked for you; change it here if you prefer another, then press Save.',
    guide: 'civitai'
  },
  {
    id: 'settings.connections',
    axis: 'models',
    title: 'Keys and connections',
    short: 'Your OpenRouter key or a model server on this PC, where ComfyUI is and how it starts, and the ElevenLabs and Civitai keys.',
    long: "Scene Chat needs something to write with: an OpenRouter key (an online service that runs AI models; you pay for what you use) or a model server on this PC, such as Ollama. It also needs ComfyUI, the program on this PC that draws the pictures. Keys stay on this PC, encrypted for your Windows account. Each key has its own Save button.",
    tryFirst: 'Paste your OpenRouter key under OpenRouter and press the Save beside it.',
    guide: 'openrouter'
  },
  {
    id: 'settings.devices',
    axis: 'chat',
    title: 'Use it on your phone',
    short: 'Scan the QR code to open Scene Chat on a phone on the same Wi-Fi; other devices type the address and the access key.',
    long: 'Everything still runs on this PC; a phone or tablet only opens it in its browser. Join the same Wi-Fi as this PC and scan the QR code with the phone: it opens Scene Chat and signs the phone in. This PC has to stay on, with Scene Chat running. If the phone cannot connect, Windows has to allow Node.js on private networks.',
    tryFirst: "Scan the QR code with your phone's camera while it is on the same Wi-Fi.",
    guide: 'phone-at-home'
  },
  {
    id: 'settings.notify',
    axis: 'chat',
    title: 'Told when a reply is ready',
    short: 'A notification on this browser or your phone when a reply or a lab turn is done and nobody is looking at it.',
    long: "When a reply is finished and no device has that chat on screen, the devices with notifications on are told; a tap opens the chat. On this PC one button turns them on. A phone needs two steps, once: install Scene Chat's own certificate, so it trusts the https address, then open that address and turn them on there. The steps and their QR codes are below.",
    tryFirst: 'Press Turn on notifications in this browser, then Send a test.',
    guide: 'phone-notifications'
  },

  // ---------------------------------------------------------------- parts of a view
  {
    id: 'settings.private',
    axis: 'models',
    title: 'Public and private',
    short: 'Your own questions and terms decide what is tagged private; a moderated lab model is handed only what is tagged public.',
    long: 'Some lab models are run by providers that filter what they read. For them, Scene Chat tags each text, picture and video public or private by your own yes-or-no questions and terms, and hands over only what is public. Until you say what is private, nothing is tagged and they get nothing. The Private switch in chat and lab headers blanks private and untagged pictures on this device.',
    tryFirst: 'Press Set it up with the lab and answer its questions, or choose Private when… and write your own, then press Save what is private.',
    lab: "Help me set up what counts as private: ask me what I want kept from moderated models and from the coding assistant, propose the questions and terms in my words, and save them once I agree."
  },
  {
    id: 'alternates',
    axis: 'models',
    after: 'rules',
    title: 'Alternates: another way to draw',
    short: 'When a condition you write holds of a picture, it and its video are made another way: own negative, caption wording and video model.',
    long: "An alternate is a second way of making pictures and videos. You write a condition in plain words, and for every picture the director (the model that plans each scene) decides whether it holds. If it does, the picture is made with the alternate's own negative prompt (what to avoid), caption wording and video model. The story text is not routed: the same writer and director handle every turn.",
    tryFirst: 'Press Make an alternate and write under Used when which pictures should be made another way.'
  }
]

export const hintDef = (id: string): HintDef | undefined => HINTS.find((h) => h.id === id)
