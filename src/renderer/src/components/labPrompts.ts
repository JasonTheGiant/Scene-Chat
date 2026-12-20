/** Prompts the lab can be started with: on its empty page, and from the pages that send to it. */

/** Setting up what counts as private, with the owner (the lab's private guide, private_get and private_set). */
export const PRIVATE_SETUP =
  'Help me set up what counts as private: ask me what I want kept from moderated models and from the coding assistant, propose the questions and terms in my words, and save them once I agree.'

/**
 * Making the private side well: pictures, or videos, of what the owner counts as private. Not all of
 * it: some of what an owner keeps private they want made and hidden, and some only hidden, so the lab
 * asks which first. What they want made becomes a private alternate (shared/alternates.ts): its own
 * models, and hidden at once; the starter goes once one is there (privateDone in LabView).
 */
export const PRIVATE_PICTURES =
  'Help me get good private pictures. Read what I count as private, then ask me which of it I actually want pictures of: some of what I keep private I want made and hidden, and some only hidden. Those pictures belong in my Default Private style (read the styles guide first): everything in chats of that style is hidden at once, and I pick it for the chats that are about that. Use it, or a new style marked private if what I want made needs more than one. Then find what makes those pictures well: look beyond LoRAs on the model I have and search for checkpoints made for this kind of picture too, compare the best of them against mine, and give the private style the one that does it best. Improve how they come out until they are good.'

export const PRIVATE_VIDEOS =
  'Help me get good private videos. Read what I count as private, then ask me which of it I actually want videos of: some of what I keep private I want made and hidden, and some only hidden. Those videos belong in my Default Private style (read the styles guide first), or another style marked private if I have one for it: everything in chats of that style is hidden at once. Give it its own video model: look beyond LoRAs on the model I have and search for checkpoints made for this kind of video too, compare the best of them against mine on those videos, and improve how they come out until they are good.'
