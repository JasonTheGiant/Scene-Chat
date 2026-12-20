import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  CircleAlert,
  Boxes,
  Check,
  ClipboardCheck,
  ClipboardPen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Code,
  Coins,
  Download,
  Eye,
  EyeOff,
  FileSearch,
  Film,
  FlaskConical,
  HardDrive,
  Image as ImageIcon,
  ListCollapse,
  Loader2,
  Menu,
  MessageCircleQuestion,
  MessagesSquare,
  PenLine,
  Pin,
  Play,
  Plus,
  Replace,
  Scale,
  Search,
  Settings2,
  Sparkles,
  Workflow,
  Send,
  SlidersHorizontal,
  Square,
  SquareCheckBig,
  StickyNote,
  Tag,
  Ticket,
  Trash2,
  Volume2,
  Wrench,
  X,
  type LucideIcon
} from 'lucide-react'
import { downloadText, LAB_PEG_LABEL, type LabAccount, type LabAccountEvent, type LabSpent, type LabChoiceAnswer, type LabDecisions, type LabDownload, type LabImage, type LabItem, type LabItemEvent, type LabPeg, type LabProgressEvent, type LabRating, type LabSession, type LabSetup, type LabStreamEvent, type LabTransfer } from '../../../shared/lab'
import { bytesText } from '../../../shared/presets'
import { asRating } from '../../../shared/screen'
import { AuthRequired, onReconnect } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'
import Hint, { HintButton } from './Hint'
import { useLayout } from '../useMobile'
import LabData from './LabData'
import { OfferChip, OffersDialog, useLabOffers } from './LabOffers'
import LabReview from './LabReview'
import LabTrial from './LabTrial'
import LabShot from './LabShot'
import { precisionText } from '../../../shared/offers'
import LabText, { Blank, ImageChip, isLabVideo, LabMedia, labImageUrl, RatingTag, showable, useHidePrivate, veilOf, VerdictMark } from './LabText'
import VideoPlayer from './VideoPlayer'
import RenderingImage from './RenderingImage'
import PrivateSwitch from './PrivateSwitch'
import { PRIVATE_PICTURES, PRIVATE_SETUP, PRIVATE_VIDEOS } from './labPrompts'
import { LAB_PICTURES_REQUEST, LAB_VIDEO_REQUEST, videoSet } from '../../../shared/onboarding'
import { alternatesIn } from '../../../shared/alternates'
import type { RulesetLibrary } from '../../../shared/rulesets'
import { DEFAULT_STYLE, type Style } from '../../../shared/styles'
import type { Settings } from '../../../shared/types'

type ToolItem = Extract<LabItem, { kind: 'tool' }>
type Progress = Omit<LabProgressEvent, 'sessionId' | 'itemId'>

const ASPECTS: Record<string, [number, number]> = { portrait: [896, 1152], landscape: [1152, 896], square: [1024, 1024] }

function parse(json?: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json ?? '') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {} // long arguments and results arrive shortened
  }
}
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

/** One line saying what a tool call is doing or did. */
function describe(item: ToolItem): { Icon: typeof Wrench; text: string } {
  const a = parse(item.args)
  const r = parse(item.result)
  const now = item.status === 'running'
  switch (item.name) {
    case 'list_models':
      return { Icon: Boxes, text: now ? 'Listing installed models' : 'Listed installed models' }
    case 'inspect_model':
      return { Icon: FileSearch, text: `${now ? 'Inspecting' : 'Inspected'} ${s(a.name)}` }
    case 'civitai_search': {
      const what = [s(a.query) && `“${s(a.query)}”`, s(a.tag) && `tag ${s(a.tag)}`, Array.isArray(a.types) && a.types.join('/')].filter(Boolean).join(' · ')
      const found = Array.isArray(r.models) ? ` → ${r.models.length} found` : ''
      return { Icon: Search, text: `${now ? 'Searching' : 'Searched'} Civitai${what ? `: ${what}` : ''}${found}` }
    }
    case 'civitai_model':
      return { Icon: Search, text: `${now ? 'Opening' : 'Opened'} Civitai model ${s(r.name) || s(a.modelId)}` }
    case 'civitai_examples':
      return { Icon: ImageIcon, text: `${now ? 'Fetching' : 'Fetched'} examples of version ${s(a.versionId)}` }
    case 'civitai_image': {
      const what = s(r.imageId) ? `image ${s(r.imageId)}` : s(r.post) ? `post ${s(r.post)}` : 'an image'
      const found = Array.isArray(r.models) ? ` → ${r.models.length} model${r.models.length === 1 ? '' : 's'}` : Array.isArray(r.images) ? ` → ${r.images.length} images` : ''
      return { Icon: Search, text: now ? 'Reading what a Civitai image was made with' : item.status === 'error' ? 'Could not read the Civitai image' : `Read what Civitai ${what} was made with${found}` }
    }
    case 'civitai_download':
      return {
        Icon: Download,
        text: now ? `Downloading version ${s(a.versionId)}` : r.already ? `Already installed: ${s(r.name)}` : `Downloaded ${s(r.name) || `version ${s(a.versionId)}`}${r.sizeMB ? ` (${s(r.sizeMB)} MB)` : ''}`
      }
    case 'delete_download': {
      // it only runs after you said yes: this row is what became of it
      const asked = Array.isArray(a.files) ? a.files.map((f) => s((f as { name?: unknown } | null)?.name)).filter(Boolean) : [s(a.name)].filter(Boolean)
      const what = asked.length === 1 ? asked[0] : `${asked.length} files`
      if (item.status === 'error') return { Icon: Trash2, text: `Not deleted: ${what}` }
      const gone = Array.isArray(r.deleted) ? r.deleted.length : undefined
      const kept = Array.isArray(r.notDeleted) ? r.notDeleted.length : 0
      return { Icon: Trash2, text: now ? `Deleting ${what}` : `Deleted ${gone !== undefined && gone !== asked.length ? `${gone} of ${asked.length} files` : what}${r.freedGB ? ` (${s(r.freedGB)} GB freed)` : ''}${kept ? ` · ${kept} could not be deleted` : ''}` }
    }
    case 'ollama_delete':
      return { Icon: Trash2, text: item.status === 'error' ? `Not deleted: ${s(a.model)}` : `${now ? 'Deleting' : 'Deleted'} ${s(a.model)} from Ollama` }
    case 'download_start': {
      // two lists since 2026-12-14 (huggingface, civitai); sessions from before have one, files
      const n = [a.huggingface, a.civitai, a.files].reduce<number>((sum, l) => sum + (Array.isArray(l) ? l.length : 0), 0)
      const queued = Array.isArray(r.started) ? (r.started as { state?: unknown }[]).filter((x) => x.state !== 'already there').length : n
      return { Icon: Download, text: now ? 'Starting downloads' : item.status === 'error' ? 'No download was started' : queued ? `Started ${queued} download${queued === 1 ? '' : 's'} in the background${r.toDownloadGB ? ` (${s(r.toDownloadGB)} GB)` : ''}` : 'Everything was there already' }
    }
    case 'downloads':
      return { Icon: Download, text: now ? 'Looking at the downloads' : 'Looked at the downloads' }
    case 'download_cancel':
      return { Icon: Download, text: `${now ? 'Stopping' : 'Stopped'} the download of ${s(a.id)}` }
    case 'resources':
      return { Icon: Boxes, text: now ? 'Looking at what is installed and in use' : `Looked at what is installed and in use${Array.isArray(r.models) ? ` (${r.models.length} models${s(a.status) ? `, ${s(a.status)}` : ''})` : ''}` }
    case 'disk_space': {
      const drives = Array.isArray(r.drives) ? (r.drives as { drive?: unknown; freeGB?: unknown; holds?: unknown }[]).filter((d) => Array.isArray(d.holds) && d.holds.length) : []
      return { Icon: HardDrive, text: now ? 'Checking disk space' : `Checked disk space${drives.length ? `: ${drives.map((d) => `${s(d.drive)} ${s(d.freeGB)} GB free`).join(', ')}` : ''}` }
    }
    case 'render': {
      const n = item.images?.length ?? 0
      const label = s(a.label)
      const made = `${n} image${n === 1 ? '' : 's'}`
      if (item.status === 'stopped') return { Icon: ImageIcon, text: `Render stopped${n ? ` after ${made}` : ''}${label ? `: ${label}` : ''}` }
      return { Icon: ImageIcon, text: now ? `Rendering${label ? `: ${label}` : ''}` : `Rendered ${made}${label ? `: ${label}` : ''}` }
    }
    case 'load_image':
      return { Icon: ImageIcon, text: `${now ? 'Loading' : 'Loaded'} an image file` }
    case 'view_image':
      return { Icon: Eye, text: now ? 'Looking at the images' : 'Looked at the images itself' }
    case 'ask_image':
      return { Icon: Eye, text: now ? 'Asking the vision model' : 'Asked the vision model' }
    case 'image_check':
    case 'image_choice':
    case 'image_scale':
    case 'image_locate':
      return { Icon: Scale, text: now ? 'Asking the decision model about the images' : 'Asked the decision model about the images' }
    case 'chat_picture_check':
      return { Icon: Scale, text: a.pointsOnly === true ? `${now ? 'Listing' : 'Listed'} what a turn's picture is checked on` : `${now ? 'Checking' : 'Checked'} a turn's picture against its direction` }
    case 'detect_list':
      return { Icon: Search, text: `${now ? 'Reading' : 'Read'} the detect list${typeof r.things === 'number' ? ` (${r.things} things)` : ''}` }
    case 'detect_list_add':
      return { Icon: Search, text: now ? 'Adding to the detect list' : typeof r.added === 'number' ? `Added ${r.added} ${r.added === 1 ? 'thing' : 'things'} to the detect list` : 'Nothing added to the detect list' }
    case 'detect_list_remove':
      return { Icon: Search, text: now ? 'Removing from the detect list' : typeof r.removed === 'number' ? `Removed ${r.removed} ${r.removed === 1 ? 'thing' : 'things'} from the detect list` : 'Nothing removed from the detect list' }
    case 'image_detect':
      return { Icon: Search, text: now ? 'Looking for the detect list in a picture' : typeof r.foundInAll === 'number' ? `Looked for the detect list in ${s(r.image)}: ${r.foundInAll} found` : 'Did not look for the detect list' }
    case 'image_detect_unasked':
      return { Icon: Search, text: now ? 'Looking for things a picture was not asked to show' : typeof r.unaskedInAll === 'number' ? `Looked through ${s(r.image)}: ${r.unaskedInAll} ${r.unaskedInAll === 1 ? 'thing' : 'things'} it was not asked to show` : 'Did not look through the picture' }
    case 'check_suite':
      return { Icon: ClipboardCheck, text: `${now ? 'Reading' : 'Read'} the check suite${Array.isArray(r.cases) ? ` (${r.cases.length} cases)` : ''}` }
    case 'check_suite_add':
    case 'check_suite_add_turn':
      return { Icon: ClipboardCheck, text: now ? 'Adding a case to the check suite' : r.added ? `Added ${s(r.added)} to the check suite` : 'No case added to the check suite' }
    case 'check_suite_exclude':
      return { Icon: ClipboardCheck, text: `${now ? 'Changing' : 'Changed'} whether ${s(a.case)} counts in the check suite` }
    case 'check_suite_run': {
      const o = r.ownerConfirmed as { questions?: number; passed?: number } | undefined
      return { Icon: ClipboardCheck, text: now ? 'Running the check suite' : `Ran the check suite${o?.questions ? `: ${o.passed} of ${o.questions} owner-confirmed questions as expected` : ''}` }
    }
    case 'decision_models':
      return { Icon: Scale, text: `${now ? 'Looking up' : 'Looked up'} the decision models` }
    case 'set_picture_check': {
      const keys = r.changed && typeof r.changed === 'object' ? Object.keys(r.changed) : []
      return { Icon: Settings2, text: now ? 'Changing the picture check' : keys.length ? `Changed the picture check: ${keys.join(', ')}` : 'Picture check unchanged' }
    }
    case 'owner_reviews':
      return { Icon: ClipboardCheck, text: `${now ? 'Reading' : 'Read'} your reviews${Array.isArray(r.reviews) ? ` (${r.reviews.length})` : ''}` }
    case 'compare_images':
      return { Icon: Scale, text: `${now ? 'Comparing' : 'Compared'} ${s(a.a)} and ${s(a.b)}${r.verdict ? `: ${s(r.verdict).split(':')[0]}` : ''}` }
    case 'set_app_settings': {
      const keys = r.changed && typeof r.changed === 'object' ? Object.keys(r.changed) : []
      // another style than the default one: its own values were changed, not Settings (rule isolation, slice C)
      const of = s(a.style) && s(a.style) !== 'default' ? ` of the style ${s(a.style)}` : ''
      return { Icon: Settings2, text: now ? `Changing the picture settings${of}` : keys.length ? `Changed the picture settings${of}: ${keys.join(', ')}` : `Picture settings${of} unchanged` }
    }
    case 'comfy_nodes':
      return { Icon: Workflow, text: `${now ? 'Looking up' : 'Looked up'} ComfyUI nodes${s(a.node) ? `: ${s(a.node)}` : s(a.search) ? `: “${s(a.search)}”` : ''}` }
    case 'run_graph': {
      const n = item.images?.length ?? 0
      const what = s(a.label) || (s(a.workflow) ? `workflow ${s(a.workflow)}` : 'a custom graph')
      if (item.status === 'stopped') return { Icon: Workflow, text: `Stopped: ${what}` }
      const made = Array.isArray(r.videos) ? `${r.videos.length} video${r.videos.length === 1 ? '' : 's'}` : Array.isArray(r.sounds) ? `${r.sounds.length} sound${r.sounds.length === 1 ? '' : 's'}` : `${n} image${n === 1 ? '' : 's'}`
      return { Icon: Workflow, text: now ? `Running ${what}` : `Ran ${what} → ${made}` }
    }
    case 'video_frames':
      return { Icon: Film, text: `${now ? 'Taking' : 'Took'} frames out of ${s(a.video)}` }
    case 'video_cuts': {
      const cuts = Array.isArray(r.cuts) ? r.cuts.length : undefined
      return { Icon: Film, text: now ? `Measuring ${s(a.video)} for cuts` : `Measured ${s(a.video)} for cuts${cuts === undefined ? '' : cuts ? ` → ${cuts} found` : ' → none'}` }
    }
    case 'video_compare':
      return { Icon: Film, text: `${now ? 'Comparing' : 'Compared'} ${s(a.a)} with ${s(a.b)}, frame for frame` }
    case 'chat_video': {
      const label = s(a.label)
      if (a.promptOnly === true) return { Icon: PenLine, text: now ? 'Writing a video prompt' : 'Wrote the video prompt with the current rules' }
      if (item.status === 'stopped') return { Icon: Film, text: `Video stopped${label ? `: ${label}` : ''}` }
      return { Icon: Film, text: `${now ? 'Making' : 'Made'} a video of a chat picture${label ? `: ${label}` : ''}` }
    }
    case 'chat_voice': {
      const label = s(a.label)
      if (item.status === 'stopped') return { Icon: Volume2, text: `Voice stopped${label ? `: ${label}` : ''}` }
      return { Icon: Volume2, text: `${now ? 'Speaking' : 'Spoke'} a chat reply${s(a.workflow) ? ` with ${s(a.workflow)}` : ''}${label ? `: ${label}` : ''}` }
    }
    case 'set_sound': {
      const keys = r.changed && typeof r.changed === 'object' ? Object.keys(r.changed) : []
      return { Icon: Settings2, text: now ? 'Changing the sound settings' : keys.length ? `Changed the sound settings: ${keys.join(', ')}` : r.adopted ? 'Adopted the sound workflow again' : 'Sound settings unchanged' }
    }
    case 'set_video': {
      const keys = r.changed && typeof r.changed === 'object' ? Object.keys(r.changed) : []
      const of = s(a.style) && s(a.style) !== 'default' ? ` of the style ${s(a.style)}` : ''
      return { Icon: Settings2, text: now ? `Changing the video settings${of}` : keys.length ? `Changed the video settings${of}: ${keys.join(', ')}` : r.adopted ? 'Adopted the video workflow again' : `Video settings${of} unchanged` }
    }
    case 'video_longest':
      return { Icon: Settings2, text: now ? `Setting the longest clip of ${s(a.workflow)}` : `Longest clip of ${s(a.workflow)}: ${typeof r.longestFrames === 'number' ? `${r.longestFrames} frames` : 'no limit'}` }
    case 'hf_files':
      return { Icon: Search, text: `${now ? 'Listing' : 'Listed'} the files of ${s(a.repo)}` }
    case 'hf_download':
      return { Icon: Download, text: now ? `Downloading ${s(a.path).split('/').pop()}` : r.already ? `Already installed: ${s(r.name)}` : `Downloaded ${s(r.name) || s(a.path).split('/').pop()}${r.sizeMB ? ` (${s(r.sizeMB)} MB)` : ''}` }
    case 'save_workflow':
      return { Icon: Workflow, text: `${now ? 'Saving' : 'Saved'} workflow ${s(a.name)}` }
    case 'workflows':
      return { Icon: Workflow, text: 'Listed saved workflows' }
    case 'chats':
      return { Icon: MessagesSquare, text: now ? 'Listing your chats' : 'Listed your chats' }
    case 'chat_turns':
      return { Icon: MessagesSquare, text: `${now ? 'Listing' : 'Listed'} the picture turns of ${s(r.character) ? `the chat with ${s(r.character)}` : 'a chat'}` }
    case 'chat_turn':
      return { Icon: MessagesSquare, text: `${now ? 'Opening' : 'Opened'} a turn${s(r.character) ? ` of the chat with ${s(r.character)}` : ''}` }
    case 'chat_direct':
      return { Icon: MessagesSquare, text: `${now ? 'Directing' : 'Directed'} a turn again${s(a.model) ? ` with ${s(a.model)}` : ''}` }
    case 'chat_recaption':
      return { Icon: PenLine, text: now ? 'Writing the caption again' : 'Wrote the caption again with the current rules' }
    case 'chat_rerun': {
      const label = s(a.label)
      const of = s(r.character) ? ` of the chat with ${s(r.character)}` : ' of a chat'
      if (item.status === 'stopped') return { Icon: MessagesSquare, text: `Turn stopped${label ? `: ${label}` : ''}` }
      return { Icon: MessagesSquare, text: `${now ? 'Making' : 'Made'} a turn${of} again${a.stopAfter === 'caption' ? ', up to its caption' : ''}${label ? `: ${label}` : ''}` }
    }
    case 'chat_replay':
    case 'chat_replay_with': {
      const label = s(a.label)
      if (item.status === 'stopped') return { Icon: ImageIcon, text: `Replay stopped${label ? `: ${label}` : ''}` }
      // a job the session had rendered already is answered with the picture there is
      if (typeof r.samePictureAs === 'string') return { Icon: ImageIcon, text: `Not rendered again: the same picture as ${r.samePictureAs}${label ? ` (${label})` : ''}` }
      const what = item.name === 'chat_replay_with' ? 'a chat picture with a change' : 'a chat picture as it was made'
      return { Icon: ImageIcon, text: `${now ? 'Replaying' : 'Replayed'} ${what}${label ? `: ${label}` : ''}` }
    }
    case 'rules_read':
      return { Icon: PenLine, text: `${now ? 'Reading' : 'Read'} the instruction wording${s(a.id) ? `: ${s(a.id)}` : ''}` }
    case 'rules_write':
      return { Icon: PenLine, text: `${now ? 'Rewriting' : 'Rewrote'} ${s(a.id) || 'an instruction block'}${s(a.reason) ? ` (${s(a.reason)})` : ''}` }
    case 'rules_reset':
      return { Icon: PenLine, text: `Reset ${s(a.id)} to the shipped wording` }
    case 'repo_files':
      return { Icon: Code, text: `${now ? 'Listing' : 'Listed'} source files${s(a.under) ? ` in ${s(a.under)}` : ''}` }
    case 'repo_read': {
      // the result's first line: "<file> · lines 1-200 of 433 · …"
      const range = /· lines (\d+-\d+) of/.exec(item.result ?? '')?.[1]
      return { Icon: Code, text: `${now ? 'Reading' : 'Read'} ${s(a.path)}${range ? `:${range}` : ''}` }
    }
    case 'repo_search': {
      const found = Array.isArray(r.matches) ? ` → ${r.matches.length + (typeof r.more === 'number' ? r.more : 0)} matches` : ''
      return { Icon: Code, text: `${now ? 'Searching' : 'Searched'} the code for “${s(a.query)}”${found}` }
    }
    case 'tag_media': {
      const count = (v: unknown): number => (Array.isArray(v) ? v.length : typeof v === 'string' && v ? 1 : 0)
      // sfw and nsfw: the names of the two in a call from before 2026-12-17
      const pub = count(a.public) + count(a.sfw)
      const priv = count(a.private) + count(a.nsfw)
      const parts = [pub && `${pub} as public`, priv && `${priv} as private`].filter(Boolean).join(', ')
      return { Icon: Tag, text: parts ? `${now ? 'Tagging' : 'Tagged'} ${parts}` : now ? 'Looking at the tags' : 'Looked at the tags' }
    }
    case 'note':
      return { Icon: StickyNote, text: now ? 'Saving a note' : 'Saved a note' }
    case 'peg_message':
      if (item.status === 'error') return { Icon: Pin, text: 'Tried to peg a message: nothing was pegged' }
      // you had it open: what it sent goes up when you close or answer it
      if (r.notChanged) return { Icon: Pin, text: 'Has a new pegged message for you: shown once you close the one you have open' }
      return { Icon: Pin, text: now ? 'Pegging a message for you' : 'Pegged a message for you: the tab on the message box' }
    case 'unpeg_message':
      if (r.notChanged) return { Icon: Pin, text: 'Wants the pegged message down: done once you close it' }
      return { Icon: Pin, text: now ? 'Taking the pegged message down' : r.was === 'nothing' ? 'No pegged message to take down' : 'Took the pegged message down' }
    case 'tickets':
      return { Icon: Ticket, text: 'Checked change requests' }
    case 'request_change':
      return { Icon: Ticket, text: r.filed ? `Filed change request ${s(r.filed)}` : now ? 'Filing a change request' : 'Change request' }
    case 'close_ticket':
      return { Icon: Ticket, text: r.closed ? `Closed change request ${s(r.closed)} as ${s(r.status)}` : now ? `Closing change request ${s(a.id)}` : `Change request ${s(a.id)} not closed` }
    case 'tool_help': {
      // the app gives a tool's description itself when the tool is called before it was read
      const names = Array.isArray(a.names) ? a.names.filter((n): n is string => typeof n === 'string') : s(a.name) ? [s(a.name)] : []
      const which = names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')
      if (typeof r.givenBeforeTheFirstCallOf === 'string') return { Icon: Wrench, text: `Was given the full description of ${r.givenBeforeTheFirstCallOf} before its first use` }
      return { Icon: Wrench, text: `${now ? 'Reading' : 'Read'} the full description of ${which || 'a tool'}` }
    }
    default:
      return { Icon: Wrench, text: item.name }
  }
}

/** The tools that make something for the owner to look at: a picture, a video, a sound, a turn, a trial. */
const MAKERS = new Set(['render', 'run_graph', 'chat_video', 'chat_voice', 'eleven_speak', 'chat_replay', 'chat_replay_with', 'chat_rerun', 'chat_recaption', 'chat_direct', 'chat_say', 'trial', 'trial_run'])

/**
 * Whether a tool row stands on its own in the conversation: it made something for review (its tiles,
 * its card), or it is making it (the live preview). Every other row is a step, folded with its
 * neighbours into a group, and its pictures (frames, examples) are small chips until it is opened.
 */
function makes(item: ToolItem): boolean {
  if (item.trial || (item.shot && item.status === 'done')) return true
  if (!MAKERS.has(item.name)) return false
  if (item.name === 'chat_video' && parse(item.args).promptOnly === true) return false
  return item.status === 'running' || !!item.images?.length
}

/** 1,240 → "1,240", 61,200 → "61k", 3,410,000 → "3.4M". */
const tokensText = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString('en-US'))
const costText = (dollars: number): string => (dollars > 0 && dollars < 0.01 ? 'under $0.01' : `$${dollars.toFixed(2)}`)
/** What some calls used, in a few words: the price where every call came with one, the tokens where they were counted. */
function spentText(s: LabSpent): string {
  const parts: string[] = []
  if (s.priced) parts.push(s.priced < s.calls ? `${costText(s.cost)} (${s.calls - s.priced} of ${s.calls} calls came without a price)` : costText(s.cost))
  if (s.counted) parts.push(`${tokensText(s.promptTokens)} tokens read`, `${tokensText(s.completionTokens)} written`)
  return parts.join(' · ')
}

/**
 * Under a turn: what it used. One line, and opened, where that went: a step sends the instructions,
 * the tool list and the whole conversation again, so most of a turn's cost is reading.
 * live: the turn is still under way, and this is its account so far (LiveSpent).
 */
function SpentRow({ item, live }: { item: LabAccount; live?: boolean }): React.JSX.Element {
  const { steps, others, sent, providers } = item
  const all = sent.instructions + sent.tools + sent.conversation
  const share = (n: number): string => `${Math.round((n / all) * 100)}%`
  const where = Object.entries(providers).sort((a, b) => b[1] - a[1])
  // where the app picked the provider, each step says which offer answered and at what precision
  const precisions = new Map<string, Set<string>>()
  for (const e of item.each ?? []) if (e.provider) (precisions.get(e.provider) ?? precisions.set(e.provider, new Set()).get(e.provider)!).add(e.offer ? precisionText(e.precision) : '')
  const precisionOf = (name: string): string => {
    const said = [...(precisions.get(name) ?? [])].filter(Boolean)
    return said.length ? ` at ${said.join(' and ')}` : ''
  }
  const broken = (item.each ?? []).reduce((n, e) => n + (e.broken ?? 0), 0)
  const head = [
    live ? (steps.priced ? `This turn so far: ${costText(steps.cost + others.cost)}` : 'This turn so far') : steps.priced ? `This turn cost ${costText(steps.cost + others.cost)}` : 'This turn',
    `${steps.calls} ${steps.calls === 1 ? 'step' : 'steps'}`,
    ...(steps.counted ? [`${tokensText(steps.promptTokens)} tokens read`, `${tokensText(steps.completionTokens)} written`] : [])
  ].join(' · ')
  return (
    <details className="lab-spent">
      <summary>
        <Coins size={12} /> {head}
      </summary>
      <div className="lab-spent-body">
        {!steps.counted && <div>The model's service did not say how many tokens these steps used.</div>}
        {steps.counted > 0 && !steps.priced && <div>No price came with these steps: a model on your own PC costs nothing per token.</div>}
        {steps.counted > 0 && (
          <div>
            Every step sends the instructions, the tool list and the whole conversation again, and that is what “read” counts.{' '}
            {steps.cachedTokens > 0
              ? `${tokensText(steps.cachedTokens)} of the ${tokensText(steps.promptTokens)} tokens read (${Math.round((steps.cachedTokens / Math.max(1, steps.promptTokens)) * 100)}%) were text the service had just read, charged at its lower price for that.`
              : 'None of it was charged at the lower price some services have for text they have just read.'}
          </div>
        )}
        {all > 0 && (
          <div>
            What was read, by length: instructions {share(sent.instructions)}, tool list {share(sent.tools)}, conversation {share(sent.conversation)}.
          </div>
        )}
        {where.length > 0 && <div>Run by {where.map(([name, n]) => (where.length > 1 ? `${name}${precisionOf(name)} (${n} ${n === 1 ? 'step' : 'steps'})` : `${name}${precisionOf(name)}`)).join(', ')}, on {item.model}.</div>}
        {broken > 0 && (
          <div>
            {broken} tool {broken === 1 ? 'call' : 'calls'} of this turn arrived unreadable or without {broken === 1 ? 'its' : 'their'} main part, and had to be made again.
          </div>
        )}
        {others.calls > 0 && (
          <div>
            Other models its tools called (to look at pictures, to write a caption again): {others.calls} {others.calls === 1 ? 'call' : 'calls'}
            {spentText(others) ? `, ${spentText(others)}` : ''}.
          </div>
        )}
        {item.session.calls > steps.calls + others.calls && <div>This lab chat so far: {spentText(item.session) || `${item.session.calls} calls`}.</div>}
      </div>
    </details>
  )
}

/**
 * The last thing in the chat while a turn is under way: what the turn has used so far, as the row
 * the finished turn gets, which then takes its place. Until the first step has ended there is
 * nothing to add up, and the line says that.
 */
function LiveSpent({ account }: { account: LabAccount | undefined }): React.JSX.Element {
  if (account) return <SpentRow item={account} live />
  return (
    <div className="lab-spent">
      <div className="lab-spent-line">
        <Coins size={12} /> This turn so far: its first step is under way
      </div>
    </div>
  )
}

/** A download under its tool row: how much has arrived, how fast, and how long the rest will take. */
function DownloadLine({ d }: { d: LabDownload }): React.JSX.Element {
  const t = downloadText(d)
  return (
    <div className="lab-download" title={d.name}>
      <div className="lab-download-bar">
        <div style={{ width: `${t.percent}%` }} />
      </div>
      <span>
        {t.size} · {t.percent}%
      </span>
      <span>{t.rate}</span>
      <span>{t.left}</span>
    </div>
  )
}

/**
 * The downloads the lab runs beside the conversation, above the message box: each with how far it
 * is, and a cross to stop it. A file that is of use only together with others says which it waits for.
 */
const TRANSFERS_OPEN = 'lab.transfersOpen'

function Transfers({ transfers, onCancel }: { transfers: LabTransfer[]; onCancel: (t: LabTransfer) => void }): React.JSX.Element | null {
  // folded to one line unless the owner opened it (remembered on this device)
  const [open, setOpenState] = useState(() => localStorage.getItem(TRANSFERS_OPEN) === '1')
  const setOpen = (v: boolean): void => {
    setOpenState(v)
    localStorage.setItem(TRANSFERS_OPEN, v ? '1' : '0')
  }
  if (!transfers.length) return null
  const labelOf = new Map(transfers.map((t) => [t.id, t.label]))
  const coming = transfers.filter((t) => t.state !== 'error')
  const failed = transfers.length - coming.length
  const left = coming.reduce((n, t) => n + Math.max(0, t.bytes - (t.download?.received ?? 0)), 0)
  if (!open) {
    // all of them as one download: how much of how much, how long the rest takes at the speed they come at together
    const total = coming.reduce((n, t) => n + t.bytes, 0)
    const received = coming.reduce((n, t) => n + Math.min(t.bytes, t.download?.received ?? 0), 0)
    const rate = coming.reduce((n, t) => n + (t.state === 'downloading' ? (t.download?.rate ?? 0) : 0), 0)
    const all = downloadText({ name: '', received, total, rate, eta: rate > 0 ? (total - received) / rate : undefined })
    const checking = coming.length > 0 && coming.every((t) => t.state === 'checking')
    return (
      <div className="lab-transfers folded" aria-label="Downloads">
        <button className="lab-transfers-fold" onClick={() => setOpen(true)} aria-expanded={false} title={`${coming.map((t) => t.file).join(', ')}${failed ? ` · ${failed} failed` : ''} · click for each download`}>
          <Download size={13} />
          <span className="lab-transfers-count">{coming.length ? `${coming.length} file${coming.length === 1 ? '' : 's'}` : 'Downloads'}</span>
          {coming.length > 0 && (
            <div className="lab-download-bar">
              <div style={{ width: `${all.percent}%` }} />
            </div>
          )}
          {coming.length > 0 && <span className="lab-transfers-size">{all.size}</span>}
          {coming.length > 0 && <span className="lab-transfers-left">{checking ? 'checking' : all.left}</span>}
          {failed > 0 && (
            <span className="lab-transfers-failed">
              <CircleAlert size={12} /> {failed} failed
            </span>
          )}
          <ChevronUp size={14} />
        </button>
      </div>
    )
  }
  return (
    <div className="lab-transfers" aria-label="Downloads">
      <button className="lab-transfers-head" onClick={() => setOpen(false)} aria-expanded title="Fold the downloads into one line">
        <Download size={13} /> {coming.length ? `Downloading ${coming.length} file${coming.length === 1 ? '' : 's'} · ${bytesText(left)} to go` : 'Downloads'}
        <span className="lab-transfers-note">The lab goes on by itself when a file can be used</span>
        <ChevronDown size={14} />
      </button>
      {transfers.map((t) => {
        // what is still coming of the files it is used together with (the ones that are there have left the list)
        const waits = t.needs.map((id) => labelOf.get(id)).filter(Boolean)
        const state =
          t.state === 'queued'
            ? 'waiting for its turn'
            : t.state === 'checking'
              ? 'checking the file'
              : t.state === 'error'
                ? 'failed'
                : t.download?.connections
                  ? `${t.download.connections} connection${t.download.connections === 1 ? '' : 's'}`
                  : 'starting'
        return (
          <div key={t.id} className={`lab-transfer ${t.state}`}>
            <div className="lab-transfer-top">
              <span className="lab-transfer-name" title={`${t.folder}/${t.file} · ${t.from}`}>
                {t.file}
              </span>
              <span className="lab-transfer-state">
                {bytesText(t.bytes)} · {state}
                {waits.length > 0 && ` · used together with ${waits.join(', ')}`}
              </span>
              <button className="icon-btn ghost" title={t.state === 'error' ? 'Take this off the list' : 'Stop this download'} aria-label={t.state === 'error' ? 'Dismiss' : 'Stop the download'} onClick={() => onCancel(t)}>
                <X size={14} />
              </button>
            </div>
            {t.download && t.state !== 'queued' && t.state !== 'error' && <DownloadLine d={t.download} />}
            {t.state === 'error' && <div className="lab-tool-error">{t.error}</div>}
          </div>
        )
      })}
    </div>
  )
}

interface Shared {
  sessionId: string
  images: Record<string, LabImage>
  /** Opens the image in the review pane. */
  onPick: (id: string) => void
  /** Greys an image out on this owner's screens, or shows it again. */
  onHide: (id: string, hidden: boolean) => void
}

const ToolRow = memo(function ToolRow({ item, progress, sessionId, images, onPick, onHide }: { item: ToolItem; progress?: Progress } & Shared): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const { Icon, text } = describe(item)
  const a = parse(item.args)
  const r = parse(item.result)
  const running = item.status === 'running'
  const hidePrivate = useHidePrivate()
  // a render that has no image number yet is known by what its call says it makes: anything but public is not shown while private content is hidden
  const veiledCall = hidePrivate && asRating(a.rating) !== 'public'
  const [w, h] = typeof a.width === 'number' && typeof a.height === 'number' ? [a.width, a.height] : (ASPECTS[s(a.aspect)] ?? (item.name === 'run_graph' ? ASPECTS.square : ASPECTS.portrait))
  // what a tool only took or fetched (frames out of a video, examples from a site) is not for review: small chips until the row is opened
  const chips = !!item.images?.length && !makes(item) && !open
  const thumbs = !!item.images?.length && (chips ? (
        <div className="lab-looked">
          {item.images.map((id) => (
            <ImageChip key={id} id={id} ctx={{ sessionId, images, onPick }} />
          ))}
        </div>
      ) : (
        <div className="lab-thumbs">
          {item.images.map((id) => {
            const image = images[id]
            if (!image) return null
            // a render has its number from the start: its tile is the live preview until the picture is there
            const live = image.state === 'rendering'
            const veil = veilOf(image, hidePrivate)
            const eye = (
              <button
                className={`lab-eye ${image.hidden ? 'on' : ''}`}
                title={image.hidden ? 'Show this image again' : 'Hide this image, whatever its tag: blanked out on your screen only. The lab still sees it.'}
                aria-label={image.hidden ? 'Show this image' : 'Hide this image'}
                onClick={() => onHide(id, !image.hidden)}
              >
                {image.hidden ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            )
            // a finished video plays where it is, in the app's player: hide upper left, review upper right
            if (!live && !veil && image.state !== 'unfinished' && isLabVideo(image))
              return (
                <div key={id} className="lab-thumb-box video">
                  <div className={`lab-thumb video ${image.review?.verdict ?? ''}`}>
                    <VideoPlayer
                      src={`${labImageUrl(sessionId, image)}#t=0.1`}
                      topLeft={eye}
                      topRight={
                        <button type="button" className="vp-btn vp-review" title={`Review ${image.label ?? id}`} aria-label="Review it" onClick={() => onPick(id)}>
                          <ClipboardPen size={15} />
                        </button>
                      }
                    >
                      <span className="lab-thumb-id">{id}</span>
                      <RatingTag image={image} />
                      <VerdictMark image={image} size={13} />
                    </VideoPlayer>
                  </div>
                </div>
              )
            return (
              <div key={id} className="lab-thumb-box">
                <button
                  className={`lab-thumb ${image.review?.verdict ?? ''} ${live ? 'live' : ''}`}
                  title={`${image.label ?? id} · ${live ? 'still rendering · click to review it already' : 'click to review'}`}
                  onClick={() => onPick(id)}
                >
                  {veil === 'hidden' || image.state === 'unfinished' || (veil && !live) ? (
                    <Blank image={image} size={24} labelled />
                  ) : live ? (
                    // not tagged public while private content is hidden: how far it is, without the picture
                    <RenderingImage preview={veil ? undefined : progress?.preview} progress={progress?.fraction} queued={progress?.fraction === undefined} width={image.width ?? w} height={image.height ?? h} />
                  ) : (
                    <LabMedia sessionId={sessionId} image={image} />
                  )}
                  <span className="lab-thumb-id">{id}</span>
                  <RatingTag image={image} />
                  <VerdictMark image={image} size={13} />
                </button>
                {eye}
              </div>
            )
          })}
        </div>
      ))
  const failed = item.status === 'error'

  return (
    <div className={`lab-tool ${item.status}`}>
      <button className="lab-tool-line" onClick={() => setOpen(!open)} aria-expanded={open} title={failed ? 'It failed: open it for what went wrong' : undefined}>
        {running ? <Loader2 size={14} className="spin" /> : failed ? <CircleAlert size={14} className="lab-failed-mark" aria-label="Failed" /> : <Icon size={14} />}
        <span className="lab-tool-text">{text}</span>
        {item.status === 'stopped' && <span className="lab-tag">stopped</span>}
        {!running && !!item.seconds && item.seconds >= 2 && <span className="lab-tool-time">{item.seconds}s</span>}
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && failed && typeof r.error === 'string' && <div className="lab-tool-error">{r.error}</div>}
      {running && progress?.download && <DownloadLine d={progress.download} />}
      {running && (item.name === 'render' || item.name === 'run_graph' || item.name === 'chat_replay' || item.name === 'chat_replay_with' || (item.name === 'chat_video' && a.promptOnly !== true)) && !item.images?.some((id) => images[id]?.state === 'rendering') && (
        <div className="lab-render-live">
          <RenderingImage preview={veiledCall ? undefined : progress?.preview} progress={progress?.fraction} queued={progress?.fraction === undefined} width={w} height={h} />
        </div>
      )}
      {(item.name === 'view_image' || item.name === 'ask_image') && Array.isArray(a.images) && (
        <div className="lab-looked">
          {a.images.map((id) => (
            <ImageChip key={String(id)} id={String(id)} ctx={{ sessionId, images, onPick }} />
          ))}
        </div>
      )}
      {item.shot && item.status === 'done' ? (
        // a single shot that made one thing: its one tile, with the trial's details pane (LabShot)
        <LabShot sessionId={sessionId} item={item} images={images} onPick={onPick} onHide={onHide}>
          {thumbs}
        </LabShot>
      ) : (
        thumbs
      )}
      {open && (
        <div className="lab-tool-detail">
          {item.name === 'ask_image' && typeof a.question === 'string' ? (
            <>
              <div className="lab-detail-label">Question</div>
              <p>{a.question}</p>
              {typeof r.answer === 'string' && (
                <>
                  <div className="lab-detail-label">Answer</div>
                  <p className="lab-pre-wrap">{r.answer}</p>
                </>
              )}
            </>
          ) : (
            <>
              <LabData label={`Input${item.provider ? ` · written by ${item.provider}` : ''}`} text={item.args} what="input" />
              {item.result !== undefined && <LabData label="Result" text={item.result} what="result" />}
            </>
          )}
        </div>
      )}
    </div>
  )
})

function Thinking({ text, live }: { text: string; live?: boolean }): React.JSX.Element {
  return (
    <details className="lab-thinking" open={live}>
      <summary>{live ? 'Thinking…' : 'Thought process'}</summary>
      <div className="lab-pre-wrap">{text}</div>
    </details>
  )
}

/** Above a message that was sent from the open pegged message: what it answers. */
function PegAnswered({ text, inline }: { text: string; inline?: boolean }): React.JSX.Element {
  return (
    <span className={`lab-from peg ${inline ? 'inline' : ''}`} title={text}>
      <Pin size={12} />
      {/* one line of it, without the marks of its markdown */}
      <span>Answer to the pegged message: {text.split('**').join('').split('`').join('')}</span>
    </span>
  )
}

/**
 * The pegged message: the one thing the lab needs you to see, as a tab that stands up from the
 * message box whatever scrolls by above it. Clicking the tab opens the message. While it is open the
 * message box takes its colour and what you send is your answer to it, and the lab cannot change it;
 * clicking the tab again closes it and leaves it up.
 */
function Peg({ peg, onToggle, onDismiss, ...shared }: { peg: LabPeg; onToggle: () => void; onDismiss: () => void } & Shared): React.JSX.Element {
  const open = !!peg.open
  return (
    <div className={`lab-peg ${open ? 'open' : ''}`}>
      {/* keyed by the message, so a new one shows itself arriving */}
      <button
        key={peg.id}
        className="lab-peg-tab"
        aria-expanded={open}
        title={open ? 'Close it. It stays pegged, your next message is an ordinary one again, and the lab may change it.' : `${LAB_PEG_LABEL[peg.kind]}: click to read it and answer`}
        onClick={onToggle}
      >
        <Pin size={13} />
        <span>{LAB_PEG_LABEL[peg.kind]}</span>
        {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
      </button>
      {open && (
        <div className="lab-peg-panel" role="region" aria-label="The pegged message">
          <div className="lab-peg-text">
            <LabText text={peg.text} {...shared} />
          </div>
          <div className="lab-peg-foot">
            <span>What you send now is your answer to this. The lab cannot change it while you have it open.</span>
            <button className="btn small" title="Take it down without answering. The lab is told that you read it, with your next message or after the step it is on." onClick={onDismiss}>
              <X size={13} /> Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * What the lab has not read yet: each entry on its own, with a cross to take it out. It reads them
 * together, as one message. Reviews alone are staged (held) until the owner presses Send here.
 */
function Queued({ item, hint, onUnqueue, onSendQueued, ...shared }: { item: Extract<LabItem, { kind: 'user' }>; hint?: string; onUnqueue?: (partId: string) => void; onSendQueued?: () => void } & Shared): React.JSX.Element {
  const parts = item.parts?.length ? item.parts : [{ id: '', text: item.text, image: undefined }]
  return (
    <div className="lab-user queued">
      {parts.map((p) => (
        <div key={p.id} className="lab-queued-part">
          <div className="lab-user-bubble">
            {p.reply && <PegAnswered text={p.reply} inline />}
            {p.from && (
              <span className="lab-from inline">
                <MessagesSquare size={12} /> {p.from}
                {p.images?.map((id) => <ImageChip key={id} id={id} ctx={shared} />)}
              </span>
            )}
            {p.image && p.text.startsWith(p.image) ? (
              <>
                <ImageChip id={p.image} ctx={shared} />
                {p.text.slice(p.image.length)}
              </>
            ) : (
              p.text
            )}
          </div>
          {p.id && onUnqueue && (
            <button className="icon-btn ghost" title={p.image ? 'Take this out of the queued message (the review stays on the image)' : 'Take this out of the queued message'} aria-label="Remove from the queue" onClick={() => onUnqueue(p.id)}>
              <X size={14} />
            </button>
          )}
        </div>
      ))}
      <div className={`lab-queued ${item.held ? 'held' : ''}`}>
        <span>{hint}</span>
        {item.held && onSendQueued && (
          <button className="btn primary small" title="Send these to the lab as one message" onClick={onSendQueued}>
            <Send size={13} /> Send
          </button>
        )}
      </div>
    </div>
  )
}

/** An answered question of the app's, folded to one line of what came of it; clicking opens it as it was asked. */
function Answered({ Icon, line, onOpen }: { Icon: typeof Trash2; line: string; onOpen: () => void }): React.JSX.Element {
  return (
    <div className="lab-tool lab-answered-line">
      <button className="lab-tool-line" onClick={onOpen} aria-expanded={false} title="Show the question and your answers">
        <Icon size={14} />
        <span className="lab-tool-text">{line}</span>
        <ChevronRight size={13} />
      </button>
    </div>
  )
}

/** The head of a question of the app's; once it is answered, a click folds it back to its line. */
function QuestionHead({ Icon, onFold, children }: { Icon: typeof Trash2; onFold?: () => void; children: React.ReactNode }): React.JSX.Element {
  if (!onFold)
    return (
      <div className="lab-question-head">
        <Icon size={15} /> {children}
      </div>
    )
  return (
    <button className="lab-question-head lab-question-fold" onClick={onFold} aria-expanded title="Fold it to one line">
      <Icon size={15} /> {children}
      <ChevronDown size={13} />
    </button>
  )
}

/** The app's question before a delete of one file, a replacement (what is private), or a long trial: yes or no, and once answered, one line. */
function ConfirmOne({ item, onAnswer, ...shared }: { item: Extract<LabItem, { kind: 'question' }>; onAnswer: (text: string) => void } & Shared): React.JSX.Element {
  const [shown, setShown] = useState(false)
  const trial = item.about === 'trial'
  const replace = item.about === 'replace'
  const open = item.answer === undefined
  const yes = item.answer === 'Yes'
  const answer = item.answer ?? ''
  // the words of each kind: what the yes does, and what a no leaves
  const w = trial
    ? { head: 'run a long trial', yes: 'Yes, run it', no: 'No', none: 'nothing was made', done: 'Ran the long trial: you said yes', skipped: 'Long trial not run: you said no', words: 'Long trial not run', hint: 'Or answer in the box below: anything but yes is a no, and nothing is rendered.' }
    : replace
      ? { head: 'replace', yes: 'Yes, replace', no: 'No, keep', none: 'nothing was changed', done: 'Replaced', skipped: 'Kept: you said no', words: 'Nothing replaced: you answered in words', hint: 'Or ask it a question in the box below. Nothing is replaced unless you say yes.' }
      : { head: 'delete', yes: 'Yes, delete', no: 'No, keep', none: 'nothing was deleted', done: 'Deleted 1', skipped: 'Skipped 1: you said no', words: 'Nothing deleted: you answered in words', hint: 'Or ask it a question in the box below. Nothing is deleted unless you say yes.' }
  const Icon = trial ? MessageCircleQuestion : replace ? Replace : Trash2
  const result = yes ? w.yes : answer === 'No' ? `No: ${w.none}` : trial && /^Not answered/.test(answer) ? answer : `${answer} (${w.none})`
  if (!open && !shown) {
    const line = yes ? w.done : answer === 'No' ? w.skipped : w.words
    return <Answered Icon={Icon} line={line} onOpen={() => setShown(true)} />
  }
  return (
    <div className={`lab-question confirm ${open ? 'open' : ''}`}>
      <QuestionHead Icon={Icon} onFold={open ? undefined : () => setShown(false)}>
        {open ? `It asks to ${w.head}: your decision` : `Asked to ${w.head}`}
      </QuestionHead>
      <LabText text={item.question} {...shared} />
      {open ? (
        <>
          <div className="lab-options">
            <button className={`btn small ${trial || replace ? 'primary' : 'danger'}`} onClick={() => onAnswer('Yes')}>
              {trial ? <Check size={13} /> : <Icon size={13} />} {w.yes}
            </button>
            <button className="btn small" onClick={() => onAnswer('No')}>
              {w.no}
            </button>
          </div>
          <div className="lab-confirm-hint">{w.hint}</div>
        </>
      ) : (
        <div className="lab-answered">
          {yes ? <Check size={13} /> : <X size={13} className="lab-kept" />} {result}
        </div>
      )}
    </div>
  )
}

const CHOICE_ANSWERS: { answer: LabChoiceAnswer; label: string; title: string }[] = [
  { answer: 'yes', label: 'Yes', title: 'Delete this one' },
  { answer: 'no', label: 'No', title: 'Keep this one' },
  { answer: 'question', label: 'Question', title: 'Keep it for now and ask the lab about it first' }
]

/**
 * The app's question before a delete that names several files: each file has its own answer (yes,
 * no, or a question about it), and they are sent together. Only what is set to yes is deleted.
 */
function ConfirmBatch({ item, onDecide, ...shared }: { item: Extract<LabItem, { kind: 'question' }>; onDecide?: (itemId: string, decisions: LabDecisions) => Promise<void> } & Shared): React.JSX.Element {
  const choices = item.choices ?? []
  const open = item.answer === undefined
  const [picked, setPicked] = useState<Record<string, LabChoiceAnswer | undefined>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const count = (a: LabChoiceAnswer): number => choices.filter((c) => picked[c.key] === a).length
  const all = choices.every((c) => picked[c.key])
  const summary = [count('yes') && `delete ${count('yes')}`, count('no') && `keep ${count('no')}`, count('question') && `ask about ${count('question')}`].filter(Boolean).join(', ')
  const submit = (): void => {
    if (!all || sending || !onDecide) return
    setSending(true)
    const decisions: LabDecisions = Object.fromEntries(choices.map((c) => [c.key, { answer: picked[c.key]!, note: picked[c.key] === 'question' ? notes[c.key]?.trim() || undefined : undefined }]))
    void onDecide(item.id, decisions).finally(() => setSending(false))
  }
  // answered in words instead (the message box): no file has an answer of its own
  const inWords = !open && !choices.some((c) => c.answer)
  const [shown, setShown] = useState(false)
  if (!open && !shown) {
    const said = (a: LabChoiceAnswer): number => choices.filter((c) => (c.answer ?? 'no') === a).length
    const line = inWords
      ? 'Nothing deleted: you answered in words'
      : [`Deleted ${said('yes')}`, `skipped ${said('no')}`, said('question') && `asked about ${said('question')}`].filter(Boolean).join(', ')
    return <Answered Icon={Trash2} line={line} onOpen={() => setShown(true)} />
  }
  return (
    <div className={`lab-question confirm ${open ? 'open' : ''}`}>
      <QuestionHead Icon={Trash2} onFold={open ? undefined : () => setShown(false)}>
        {open ? 'It asks to delete: your decision, file by file' : 'Asked to delete'}
      </QuestionHead>
      <LabText text={item.question} {...shared} />
      {open && (
        <div className="lab-choice-all">
          Set all to
          <button className="btn small" onClick={() => setPicked(Object.fromEntries(choices.map((c) => [c.key, 'yes'])))}>
            Yes
          </button>
          <button className="btn small" onClick={() => setPicked(Object.fromEntries(choices.map((c) => [c.key, 'no'])))}>
            No
          </button>
        </div>
      )}
      <div className="lab-choices">
        {choices.map((c) => {
          const said = open ? picked[c.key] : c.answer
          return (
            <div key={c.key} className={`lab-choice ${said ?? ''}`}>
              <div className="lab-choice-text">
                <LabText text={c.text} {...shared} />
              </div>
              {open ? (
                <div className="segmented lab-choice-toggle" role="radiogroup" aria-label={`What to do with ${c.key}`}>
                  {CHOICE_ANSWERS.map((a) => (
                    <button key={a.answer} role="radio" aria-checked={said === a.answer} title={a.title} className={said === a.answer ? `active ${a.answer}` : ''} onClick={() => setPicked((p) => ({ ...p, [c.key]: a.answer }))}>
                      {a.label}
                    </button>
                  ))}
                </div>
              ) : (
                !inWords && <span className={`lab-choice-said ${said ?? ''}`}>{said === 'yes' ? 'Yes, delete' : said === 'question' ? 'Question' : 'No, keep'}</span>
              )}
              {open && said === 'question' && (
                <input
                  className="input lab-choice-note"
                  placeholder="What do you want to know about it? (optional)"
                  value={notes[c.key] ?? ''}
                  maxLength={600}
                  onChange={(e) => setNotes((n) => ({ ...n, [c.key]: e.target.value }))}
                  onKeyDown={(e) => e.key === 'Enter' && submit()}
                />
              )}
              {!open && c.note && <div className="lab-choice-asked">{c.note}</div>}
            </div>
          )
        })}
      </div>
      {open ? (
        <>
          <div className="lab-options">
            <button className={`btn small ${count('yes') ? 'danger' : ''}`} disabled={!all || sending} onClick={submit}>
              {count('yes') > 0 && <Trash2 size={13} />} {all ? `Confirm: ${summary}` : 'Answer each file first'}
            </button>
          </div>
          <div className="lab-confirm-hint">Only what you set to Yes is deleted. A file with a question stays, and the lab answers you first. Or write to it in the box below: then nothing is deleted.</div>
        </>
      ) : (
        <div className="lab-answered">
          {inWords ? <X size={13} className="lab-kept" /> : <Check size={13} />} {inWords ? `${item.answer} (nothing was deleted)` : item.answer}
        </div>
      )}
    </div>
  )
}

/**
 * The answers a question of the orchestrator's suggests, and a field for one of the owner's own.
 * One answer: a click on an option sends it. Several (multiple): options are ticked and sent together,
 * one per line, with what is written in the field as the last line; nothing ticked is "None of these".
 */
function QuestionOptions({ options, multiple, onAnswer }: { options: string[]; multiple: boolean; onAnswer: (text: string) => void }): React.JSX.Element {
  const [picked, setPicked] = useState<string[]>([])
  const [other, setOther] = useState('')
  const own = other.trim()
  const send = (): void => {
    if (!multiple) {
      if (own) onAnswer(own)
      return
    }
    const lines = [...options.filter((o) => picked.includes(o)).map((o) => `- ${o}`), ...(own ? [`- Other: ${own}`] : [])]
    onAnswer(lines.length ? lines.join('\n') : 'None of these.')
  }
  const toggle = (o: string): void => setPicked((p) => (p.includes(o) ? p.filter((x) => x !== o) : [...p, o]))
  return (
    <>
      <div className={`lab-options ${multiple ? 'multiple' : ''}`}>
        {options.map((o) =>
          multiple ? (
            <button key={o} className={`btn small ${picked.includes(o) ? 'picked' : ''}`} aria-pressed={picked.includes(o)} onClick={() => toggle(o)}>
              {picked.includes(o) ? <SquareCheckBig size={14} /> : <Square size={14} />} {o}
            </button>
          ) : (
            <button key={o} className="btn small" onClick={() => onAnswer(o)}>
              {o}
            </button>
          )
        )}
      </div>
      <div className="lab-other">
        <input
          className="input small"
          value={other}
          placeholder={multiple ? 'Other (optional)…' : 'Other…'}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && (own || multiple)) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className={`btn small ${multiple || own ? 'primary' : ''}`} disabled={!multiple && !own} onClick={send}>
          <Send size={13} /> {multiple && !picked.length && !own ? 'None of these' : 'Send'}
        </button>
      </div>
    </>
  )
}

/** Onboarding's mark that the owner said "Not now" to the lab page's Civitai card. */
const CIVITAI_LATER = 'lab.civitaiLater'

/** A notice that the turn paused at the step limit (by its mark, or by its words in sessions from before the mark). */
const isPause = (item: LabItem): boolean => item.kind === 'notice' && (!!item.pause || /^Paused after \d+ steps\./.test(item.text))

const ItemView = memo(function ItemView({
  item,
  progress,
  onAnswer,
  onDecide,
  pausedNow,
  hint,
  onUnqueue,
  onSendQueued,
  ...shared
}: {
  item: LabItem
  progress?: Progress
  onAnswer: (text: string) => void
  onDecide?: (itemId: string, decisions: LabDecisions) => Promise<void>
  /** A pause at the step limit that is still the last word: nothing was sent since, and it is not running. */
  pausedNow?: boolean
  hint?: string
  onUnqueue?: (partId: string) => void
  onSendQueued?: () => void
} & Shared): React.JSX.Element {
  const hidePrivate = useHidePrivate()
  switch (item.kind) {
    case 'user':
      if (item.queued) return <Queued item={item} hint={hint} onUnqueue={onUnqueue} onSendQueued={onSendQueued} {...shared} />
      return (
        <div className="lab-user">
          {item.reply && <PegAnswered text={item.reply} />}
          {item.from && (
            <div className="lab-from">
              <MessagesSquare size={12} /> {item.from}
            </div>
          )}
          <div className="lab-user-bubble">{item.text}</div>
          {!!item.images?.length && (
            <div className="lab-thumbs lab-from-media">
              {item.images.map((id) => {
                const image = shared.images[id]
                return image ? (
                  <button key={id} className={`lab-thumb ${image.review?.verdict ?? ''}`} title={`${image.label ?? id} · click to review`} onClick={() => shared.onPick(id)}>
                    {showable(image, hidePrivate) ? <LabMedia sessionId={shared.sessionId} image={image} /> : <Blank image={image} size={24} labelled />}
                    <span className="lab-thumb-id">{id}</span>
                    <RatingTag image={image} />
                    <VerdictMark image={image} size={13} />
                  </button>
                ) : null
              })}
            </div>
          )}
        </div>
      )
    case 'assistant':
      return (
        <div className="lab-assistant">
          {item.thinking && <Thinking text={item.thinking} />}
          {item.text && <LabText text={item.text} {...shared} />}
        </div>
      )
    case 'tool':
      // a trial's row is its card, once the trial has its number (the plain row while it is planned or asked about)
      if ((item.name === 'trial' || item.name === 'trial_run') && item.trial)
        return (
          <LabTrial sessionId={shared.sessionId} item={item} progress={progress} onPick={shared.onPick}>
            <ToolRow item={item} progress={progress} {...shared} />
          </LabTrial>
        )
      return <ToolRow item={item} progress={progress} {...shared} />
    case 'question':
      // the app's own question before something is deleted: yes, no, or a question back through the message box
      if (item.confirm && item.choices?.length) return <ConfirmBatch item={item} onDecide={onDecide} {...shared} />
      // the app's own question before a long trial or a delete: the call waits for it; yes does it, anything else nothing
      if (item.confirm) return <ConfirmOne item={item} onAnswer={onAnswer} {...shared} />

      return (
        <div className={`lab-question ${item.answer === undefined ? 'open' : ''}`}>
          <div className="lab-question-head">
            <MessageCircleQuestion size={15} /> {item.answer === undefined ? 'It needs your answer' : 'Question'}
          </div>
          <LabText text={item.question} {...shared} />
          {item.answer === undefined ? (
            !!item.options?.length && <QuestionOptions options={item.options} multiple={!!item.multiple} onAnswer={onAnswer} />
          ) : (
            <div className="lab-answered">
              <Check size={13} /> {item.answer}
            </div>
          )}
        </div>
      )
    case 'notice':
      return <div className={`lab-notice ${item.tone} ${isPause(item) ? `paused ${pausedNow ? 'now' : ''}` : ''}`}>{item.text}</div>
    case 'spent':
      return <SpentRow item={item} />
  }
})

/** A row that is a step of the lab's work, not something for the owner: a tool call that made nothing for review, or thinking with no words to you. */
const isStep = (item: LabItem): boolean => (item.kind === 'tool' ? !makes(item) : item.kind === 'assistant' ? !item.text?.trim() : false)

type Entry = { key: string; item: LabItem } | { key: string; steps: LabItem[] }

/** The conversation's rows with each run of two or more steps folded into one group. */
function grouped(items: LabItem[]): Entry[] {
  const out: Entry[] = []
  let run: LabItem[] = []
  const flush = (): void => {
    if (run.length > 1) out.push({ key: `steps-${run[0].id}`, steps: run })
    else if (run.length) out.push({ key: run[0].id, item: run[0] })
    run = []
  }
  for (const item of items) {
    if (isStep(item)) run.push(item)
    else {
      flush()
      out.push({ key: item.id, item })
    }
  }
  flush()
  return out
}

/**
 * Steps in a row, folded to one line: how many tool calls, whether one failed, what they did, and the
 * time they took. While one of them runs, it is shown under the line with how far it is. A click opens
 * every step as its own row.
 */
const StepGroup = memo(function StepGroup({ steps, progress, onAnswer, ...shared }: { steps: LabItem[]; progress: Record<string, Progress>; onAnswer: (text: string) => void } & Shared): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const tools = steps.filter((i): i is ToolItem => i.kind === 'tool')
  const running = tools.find((t) => t.status === 'running')
  const failed = tools.filter((t) => t.status === 'error').length
  const seconds = tools.reduce((n, t) => n + (t.status === 'running' ? 0 : (t.seconds ?? 0)), 0)
  const what = tools.filter((t) => t !== running).map((t) => describe(t).text)
  const count = tools.length ? `${tools.length} tool call${tools.length === 1 ? '' : 's'}` : `${steps.length} thoughts`
  return (
    <div className={`lab-steps ${open ? 'open' : ''}`}>
      <button className="lab-steps-line" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? 'Fold these steps' : what.join('\n')}>
        {running ? <Loader2 size={14} className="spin" /> : <ListCollapse size={14} />}
        <span className="lab-steps-count">{count}</span>
        {failed > 0 && (
          <span className="lab-steps-failed" title={`${failed} of them failed: open them for what went wrong`}>
            <CircleAlert size={12} /> {failed}
          </span>
        )}
        <span className="lab-steps-what">{what.join(' · ')}</span>
        {seconds >= 2 && <span className="lab-tool-time">{Math.round(seconds)}s</span>}
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open ? (
        <div className="lab-steps-body">
          {steps.map((item) => (
            <ItemView key={item.id} item={item} progress={item.kind === 'tool' ? progress[item.id] : undefined} onAnswer={onAnswer} {...shared} />
          ))}
        </div>
      ) : (
        running && <ToolRow item={running} progress={progress[running.id]} {...shared} />
      )}
    </div>
  )
})

const isQueued = (item: LabItem | undefined): boolean => item?.kind === 'user' && !!item.queued

function applyItem(session: LabSession, e: LabItemEvent): LabSession {
  const i = session.items.findIndex((x) => x.id === e.item.id)
  const others = session.items.filter((x) => x.id !== e.item.id)
  const items = e.gone
    ? others
    : i < 0 || (isQueued(session.items[i]) && !isQueued(e.item))
      ? [...others, e.item] // new, or a queued message that was read: it belongs where it was read
      : session.items.map((x, j) => (j === i ? e.item : x))
  // the row of a finished turn takes the place of its running account
  return { ...session, items, images: e.images ? { ...session.images, ...e.images } : session.images, account: e.item.kind === 'spent' && !e.gone ? undefined : session.account }
}

const NO_IMAGES: Record<string, LabImage> = {}

/**
 * A starter for setting something up with the lab: an icon that changes on a beat, so it stands out
 * among the examples. Shown only while that thing is not set up (SetupStarters).
 */
function Starter({ kind, icons, title, about, onPick, disabled }: { kind: string; icons: [LucideIcon, LucideIcon]; title: string; about: string; onPick: () => void; disabled?: boolean }): React.JSX.Element {
  const [second, setSecond] = useState(false)
  useEffect(() => {
    const beat = setInterval(() => setSecond((x) => !x), 1800)
    return () => clearInterval(beat)
  }, [])
  const Icon = icons[second ? 1 : 0]
  return (
    <button className={`lab-example lab-starter lab-starter-${kind} ${second ? 'second' : ''}`} disabled={disabled} onClick={onPick}>
      <span className="lab-starter-icon" aria-hidden>
        <Icon size={18} />
      </span>
      <span>
        <strong>{title}</strong>
        <em>{about}</em>
      </span>
    </button>
  )
}

/**
 * What is not set up yet, read when the lab's empty page opens: what is private, a picture model, a
 * video model; and done, what is known to be set up (nothing that could not be read counts as either).
 */
interface SetUpState {
  private: boolean
  pictures: boolean
  video: boolean
  done: { private: boolean; pictures: boolean; video: boolean }
  /** What the private starters set up: a private alternate, and one with a video model of its own. */
  privateDone: { pictures: boolean; video: boolean }
}

/**
 * Whether the private side is set up: a private alternate (pictures), and a private alternate with a video
 * workflow of its own, in Settings, a style, or a ruleset of its tag (video).
 */
/**
 * Whether private pictures and videos are set up: a style marked private whose picture (or video) model
 * is not simply Settings' (the preferred way; Default Private is there on every install as a copy of
 * Settings, so being there is not being set up), or a private alternate (its videos once it has a video
 * workflow of its own).
 */
function privateDone(lib: RulesetLibrary | undefined, settings: Settings | undefined, styles: Style[]): { pictures: boolean; video: boolean } {
  const own = alternatesIn(lib).filter((a) => a.private)
  const hasVideo = (name: string): boolean =>
    !!settings?.video?.byAlternate?.[name]?.workflow?.trim() ||
    styles.some((s) => !!s.video?.byAlternate?.[name]?.workflow?.trim()) ||
    (lib?.rulesets ?? []).some((r) => r.tags.includes(name) && !!r.uses?.video?.workflow?.trim())
  // the default style is Settings' own models, so it is never set up apart from them
  const privateStyles = styles.filter((s) => s.privacy === 'private' && s.id !== DEFAULT_STYLE)
  const differs = (mine: Record<string, unknown> | undefined, theirs: Record<string, unknown> | undefined, keys: string[]): boolean =>
    !!mine && keys.some((k) => JSON.stringify(mine[k] ?? null) !== JSON.stringify(theirs?.[k] ?? null))
  const ownPicture = (s: Style): boolean =>
    !!s.image?.workflow?.trim() && differs(s.image as Record<string, unknown>, settings?.comfy as unknown as Record<string, unknown>, ['workflow', 'unet', 'clip', 'vae', 'loras', 'steps', 'cfg', 'sampler', 'scheduler'])
  const ownVideo = (s: Style): boolean => !!s.video?.workflow?.trim() && differs(s.video as Record<string, unknown>, settings?.video as unknown as Record<string, unknown>, ['workflow', 'loras', 'unet', 'steps', 'cfg'])
  return { pictures: privateStyles.some(ownPicture) || own.length > 0, video: privateStyles.some(ownVideo) || own.some((a) => hasVideo(a.name)) }
}

function useNotSetUp(): SetUpState | undefined {
  const [state, setState] = useState<SetUpState>()
  useEffect(() => {
    let gone = false
    void Promise.all([
      window.api.screen.status().catch(() => undefined),
      window.api.settings.get().catch(() => undefined),
      window.api.styles.list().catch(() => []),
      window.api.rulesets.get().catch(() => undefined)
    ]).then(([screen, settings, styles, lib]) => {
      if (gone) return
      const c = settings?.comfy
      setState({
        private: screen?.criteria === 'unset',
        pictures: !!c && !c.workflow?.trim(),
        video: !!settings && !videoSet(settings.video?.workflow, styles),
        done: { private: screen?.criteria === 'set' || screen?.criteria === 'everything', pictures: !!c?.workflow?.trim(), video: !!settings && videoSet(settings.video?.workflow, styles) },
        // unread (undefined library): counted as set up, so the starters do not show on a guess
        privateDone: lib ? privateDone(lib, settings, styles) : { pictures: true, video: true }
      })
    })
    return () => {
      gone = true
    }
  }, [])
  return state
}

function SetupStarters({ onPick }: { onPick: (text: string) => void }): React.JSX.Element | null {
  const todo = useNotSetUp()
  // pictures and video are drawn by ComfyUI, and the lab tests a model on it: both wait until it answers
  const comfyOnline = useStore((s) => s.comfy.online)
  if (!todo) return null
  const noComfy = 'Start ComfyUI first (Home → Getting set up): the lab tests the model on it'
  // once what is private is set and a model is set up: making the private side of it well
  const { done } = todo
  return (
    <>
      {todo.private && <Starter kind="private" icons={[Eye, EyeOff]} title="Set up what's private" about="Decide together what is kept from moderated models and the coding assistant" onPick={() => onPick(PRIVATE_SETUP)} />}
      {todo.pictures && <Starter kind="pictures" icons={[ImageIcon, Sparkles]} title="Set up pictures" about={comfyOnline ? 'Pick, download and test a picture model that fits this PC' : noComfy} disabled={!comfyOnline} onPick={() => onPick(LAB_PICTURES_REQUEST)} />}
      {todo.video && (
        <Starter kind="video" icons={[Film, Play]} title="Set up video" about={!comfyOnline ? noComfy : todo.pictures ? 'Turn a picture into a short clip (set up pictures first)' : 'Pick, download and test a model that turns a picture into a short clip'} disabled={!comfyOnline} onPick={() => onPick(LAB_VIDEO_REQUEST)} />
      )}
      {done.private && done.pictures && !todo.privateDone.pictures && (
        <Starter kind="private-pictures" icons={[ImageIcon, EyeOff]} title="Private pictures" about={comfyOnline ? 'Try and tune the picture model on what you count as private' : noComfy} disabled={!comfyOnline} onPick={() => onPick(PRIVATE_PICTURES)} />
      )}
      {done.private && done.video && !todo.privateDone.video && (
        <Starter kind="private-video" icons={[Film, EyeOff]} title="Private videos" about={comfyOnline ? 'Try and tune the video model on what you count as private' : noComfy} disabled={!comfyOnline} onPick={() => onPick(PRIVATE_VIDEOS)} />
      )}
    </>
  )
}

const EXAMPLES = [
  'List what is installed and tell me what each LoRA is for.',
  'Find the five most downloaded style LoRAs on Civitai for the picture model in use and summarise what each promises.',
  'Validate the newest LoRA in my folder: baseline against strengths 0.6, 0.8 and 1.0 on one seed, then tell me whether to keep it.'
]

/**
 * The lab: a conversation with the orchestrator, which works through tools and shows what it does.
 * Which session is shown is the store's (the address names it); the list of sessions is in the sidebar.
 */
export default function LabView(): React.JSX.Element {
  const { labSession, labDraft, settingsOpen, openSettings, set, toast } = useStore()
  const onboarding = useStore((s) => s.onboarding)
  const layout = useLayout()
  const [session, setSession] = useState<LabSession>()
  const [stream, setStream] = useState<LabStreamEvent>()
  const [progress, setProgress] = useState<Record<string, Progress>>({})
  /** Failed downloads the owner has waved away from above the message box. */
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [setup, setSetup] = useState<LabSetup>()
  const [draft, setDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  /** Conversation only, chosen before there is a session: given to the session the first message makes. */
  const [talkNew, setTalkNew] = useState(false)
  /** The image open in the review pane. */
  const [reviewing, setReviewing] = useState<string>()

  /** The session on screen, for the event handlers. */
  const currentId = useRef<string | undefined>(undefined)
  /** Item events that arrive while a session is being fetched are applied on top of the fetched copy. */
  const loading = useRef<{ id: string; events: LabItemEvent[]; account?: LabAccountEvent } | undefined>(undefined)
  /** A session this view just created is already on screen: no fetch. */
  const created = useRef<string | undefined>(undefined)

  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  const touch = window.matchMedia('(hover: none)').matches

  // a request put in the message box from elsewhere ("Have the lab set up pictures"): the owner reads it, changes it if they like, and sends it
  useEffect(() => {
    if (labDraft === undefined || labSession) return
    setDraft(labDraft)
    set({ labDraft: undefined })
    requestAnimationFrame(() => {
      const el = input.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labDraft, labSession])

  // the lab's settings: at the start, and again whenever Settings (where they are changed) has closed
  useEffect(() => {
    if (!settingsOpen) void window.api.lab.setup().then(setSetup).catch(() => undefined)
  }, [settingsOpen])
  useEffect(() => {
    if (!touch) input.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // the session named by the route
  useEffect(() => {
    if (labSession && created.current === labSession) {
      created.current = undefined
      return
    }
    setStream(undefined)
    setProgress({})
    setReviewing(undefined)
    pinned.current = true
    currentId.current = labSession
    if (!labSession) {
      loading.current = undefined
      setSession(undefined)
      setTalkNew(false)
      return
    }
    let cancelled = false
    loading.current = { id: labSession, events: [] }
    setSession(undefined)
    window.api.lab
      .get(labSession)
      .then((fetched) => {
        if (cancelled) return
        const waited = loading.current?.id === fetched.id ? loading.current : undefined
        loading.current = undefined
        const loaded = (waited?.events ?? []).reduce(applyItem, fetched)
        // the turn used something more while the session was on its way here
        setSession(waited?.account ? { ...loaded, account: waited.account.account } : loaded)
        // loaded in the middle of a tool call: where it stands, until its next event says more
        const at = fetched.progress
        if (at) setProgress((p) => ({ [at.itemId]: { fraction: at.fraction, preview: at.preview, download: at.download }, ...p }))
      })
      .catch((e) => {
        if (cancelled) return
        loading.current = undefined
        if (!(e instanceof AuthRequired)) toast(errorText(e))
        set({ labSession: undefined })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labSession])

  // an image that is new (a render that just got its number), changed, or (gone) given up
  const applyImage = useCallback(
    (image: LabImage, gone = false) =>
      setSession((cur) => {
        if (!cur) return cur
        if (!gone) return { ...cur, images: { ...cur.images, [image.id]: image } }
        const images = { ...cur.images }
        delete images[image.id]
        return { ...cur, images }
      }),
    []
  )

  // live updates
  useEffect(() => {
    const ev = window.api.events
    const offs = [
      ev.onLabItem((e) => {
        if (loading.current?.id === e.sessionId) return void loading.current.events.push(e)
        if (e.sessionId !== currentId.current) return
        // a notice the owner is to see at once (the trial's fallback to single shots): over the page as well as in the conversation
        if (e.item.kind === 'notice' && e.item.popup) useStore.getState().toast(e.item.text, 'info', 15000)
        setSession((cur) => (cur && cur.id === e.sessionId ? applyItem(cur, e) : cur))
        setStream((st) => (st?.itemId === e.item.id ? undefined : st))
        if (e.item.kind === 'tool' && e.item.status !== 'running')
          setProgress((p) => {
            if (!(e.item.id in p)) return p
            const rest = { ...p }
            delete rest[e.item.id]
            return rest
          })
      }),
      ev.onLabImage((e) => {
        if (e.sessionId === currentId.current) applyImage(e.image, e.gone)
      }),
      ev.onLabStatus((e) => {
        if (e.sessionId !== currentId.current) return
        setSession((cur) => (cur && cur.id === e.sessionId ? { ...cur, status: e.status, title: e.title, model: e.model, updatedAt: e.updatedAt } : cur))
        if (e.status !== 'running') {
          setStream(undefined)
          setProgress({})
        }
      }),
      ev.onLabStream((e) => {
        if (e.sessionId === currentId.current) setStream(e)
      }),
      // what the turn under way has used so far
      ev.onLabAccount((e) => {
        if (loading.current?.id === e.sessionId) return void (loading.current.account = e)
        if (e.sessionId === currentId.current) setSession((cur) => (cur && cur.id === e.sessionId ? { ...cur, account: e.account } : cur))
      }),
      ev.onLabPeg((e) => {
        if (e.sessionId === currentId.current) setSession((cur) => (cur && cur.id === e.sessionId ? { ...cur, peg: e.peg } : cur))
      }),
      // the provider that serves the chat changed: the app picked one, or the owner did on another device
      ev.onLabOffer((e) => {
        if (e.sessionId === currentId.current) setSession((cur) => (cur && cur.id === e.sessionId ? { ...cur, offer: e.offer } : cur))
      }),
      ev.onLabProgress((e) => {
        if (e.sessionId !== currentId.current) return
        setProgress((p) => {
          const cur = p[e.itemId] ?? {}
          return { ...p, [e.itemId]: { fraction: e.fraction ?? cur.fraction, preview: e.preview ?? cur.preview, download: e.download ?? cur.download } }
        })
      }),
      // a download that runs beside the conversation: shown above the message box until it is over
      ev.onLabTransfer((e) => {
        const t = e.transfer
        if (!t.session || t.session !== currentId.current) return
        setSession((cur) => {
          if (!cur || cur.id !== t.session) return cur
          const others = (cur.transfers ?? []).filter((x) => x.id !== t.id)
          const over = t.state === 'done' || t.state === 'cancelled'
          // a download that only waits inside a tool call is shown there, not here: it never arrives as one of these
          return { ...cur, transfers: over ? others : [...others, t].sort((a, b) => a.createdAt - b.createdAt) }
        })
      }),
      // events were missed (the phone put the page to sleep, a dropped connection): the session as it is now, and
      // where the tool call under way stands; progress kept from before belongs to a call that may be long over
      // (a trial's tile in hand showed the progress of a later tile), so it goes
      onReconnect(() => {
        const id = currentId.current
        if (!id) return
        void window.api.lab
          .get(id)
          .then((fresh) => {
            if (currentId.current !== id) return
            setSession(fresh)
            setStream(undefined)
            const at = fresh.progress
            setProgress(at ? { [at.itemId]: { fraction: at.fraction, preview: at.preview, download: at.download } } : {})
          })
          .catch(() => undefined)
      })
    ]
    return () => offs.forEach((off) => void off())
  }, [])

  // stay at the bottom while it works, unless the owner scrolled up
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [session, stream, progress])
  useEffect(() => {
    const el = scroller.current
    if (!el || !inner.current) return
    const ro = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(inner.current)
    return () => ro.disconnect()
  }, [])

  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [draft])

  const status = session?.status ?? 'idle'
  const running = status === 'running'
  const noModel = !!setup && !setup.config.orchestratorModel
  // no Civitai token: the lab can search Civitai but many downloads there are refused; shown until a token is saved or "Not now"
  const noCivitai = !!setup && !setup.civitaiToken && !!onboarding && !onboarding.seen[CIVITAI_LATER]
  const civitaiLater = (): void => {
    void window.api.onboarding
      .seen(CIVITAI_LATER)
      .then((next) => set({ onboarding: next }))
      .catch(() => undefined)
  }

  const send = async (text: string, fromDraft = false): Promise<void> => {
    const message = text.trim()
    if (!message) return
    if (fromDraft) setDraft('')
    pinned.current = true
    // written with the pegged message open: sent as the answer to it, and the message comes down
    const answering = fromDraft && session?.peg?.open ? session.peg : undefined
    try {
      let id = session?.id
      if (!id) {
        let fresh = await window.api.lab.create()
        id = fresh.id
        if (talkNew) fresh = { ...fresh, conversationOnly: await window.api.lab.conversationOnly(id, true) }
        created.current = id
        currentId.current = id
        setSession(fresh)
        set({ labSession: id, labSessions: [fresh, ...useStore.getState().labSessions.filter((x) => x.id !== fresh.id)] })
      }
      if (answering) setSession((cur) => (cur && cur.peg?.id === answering.id ? { ...cur, peg: undefined } : cur))
      await window.api.lab.send(id, message, answering ? { peg: answering.id } : undefined)
    } catch (e) {
      // the message may not have arrived: give the text back, and the message it answers
      if (fromDraft && !input.current?.value) setDraft(message)
      if (answering) setSession((cur) => (cur && !cur.peg ? { ...cur, peg: answering } : cur))
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    }
  }

  const stop = (): void => {
    if (session) void window.api.lab.stop(session.id).catch((e) => toast(errorText(e)))
  }

  const talkOnly = session ? !!session.conversationOnly : talkNew
  /** The Conversation only switch: shown at once, and put back if the server could not keep it. */
  const toggleTalk = (): void => {
    const next = !talkOnly
    if (!session) return setTalkNew(next)
    const id = session.id
    const show = (on: boolean): void => setSession((cur) => (cur && cur.id === id ? { ...cur, conversationOnly: on || undefined } : cur))
    show(next)
    window.api.lab
      .conversationOnly(id, next)
      .then(show)
      .catch((e) => {
        show(!next)
        if (!(e instanceof AuthRequired)) toast(errorText(e))
      })
  }

  /** The owner opens the pegged message, closes it or dismisses it: shown at once, and the server says how it then stands. */
  const pegAct = (action: 'open' | 'close' | 'dismiss'): void => {
    const peg = session?.peg
    if (!session || !peg) return
    const id = session.id
    const show = (next: LabPeg | undefined): void => setSession((cur) => (cur && cur.id === id ? { ...cur, peg: next } : cur))
    show(action === 'dismiss' ? undefined : { ...peg, open: action === 'open' || undefined })
    if (action === 'open' && !touch) input.current?.focus()
    window.api.lab
      .peg(id, peg.id, action)
      .then((next) => show(next ?? undefined))
      .catch((e) => {
        show(peg)
        if (!(e instanceof AuthRequired)) toast(errorText(e))
      })
  }

  // stable callbacks, so a streamed reply re-renders only itself and not every earlier item
  const sendRef = useRef(send)
  sendRef.current = send
  const onAnswer = useCallback((t: string) => void sendRef.current(t), [])
  const onDecide = useCallback(
    async (itemId: string, decisions: LabDecisions): Promise<void> => {
      const id = currentId.current
      if (!id) return
      pinned.current = true
      await window.api.lab.decide(id, itemId, decisions).catch((e) => {
        if (!(e instanceof AuthRequired)) toast(errorText(e))
      })
    },
    [toast]
  )
  const onPick = useCallback((id: string) => setReviewing(id), [])
  const onUnqueue = useCallback((partId: string) => {
    const id = currentId.current
    if (id) void window.api.lab.unqueue(id, partId).catch((e) => toast(errorText(e)))
  }, [toast])
  // the staged reviews go to the lab as one message
  const onSendQueued = useCallback(() => {
    const id = currentId.current
    if (!id) return
    pinned.current = true
    void window.api.lab.sendQueued(id).catch((e) => {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    })
  }, [toast])
  const onHide = useCallback(
    (imageId: string, hidden: boolean) => {
      const id = currentId.current
      if (id) void window.api.lab.hide(id, imageId, hidden).then((image) => applyImage(image)).catch((e) => toast(errorText(e)))
    },
    [applyImage, toast]
  )
  const onRate = useCallback(
    (imageId: string, rating: LabRating | null) => {
      const id = currentId.current
      if (id) void window.api.lab.rate(id, imageId, rating).then((image) => applyImage(image)).catch((e) => toast(errorText(e)))
    },
    [applyImage, toast]
  )
  const onCancelDownload = useCallback(
    (t: LabTransfer) => {
      if (t.state === 'error') return setDismissed((d) => new Set(d).add(t.id))
      if (!confirm(`Stop the download of ${t.file}? What has arrived of it is removed.`)) return
      void window.api.lab.cancelDownload(t.id).catch((e) => toast(errorText(e)))
    },
    [toast]
  )
  const transfers = (session?.transfers ?? []).filter((t) => !dismissed.has(t.id))
  const downloading = transfers.some((t) => t.state !== 'error')
  const images = session?.images ?? NO_IMAGES
  const shared: Shared = { sessionId: session?.id ?? '', images, onPick, onHide }
  const items = session?.items ?? []
  // the queued message stays at the bottom, under whatever the lab does in the meantime, until it is read
  const queued = items.filter(isQueued)
  const flow = queued.length ? items.filter((i) => !isQueued(i)) : items
  // the last pause at the step limit, while nothing the owner wrote came after it and the lab is not working
  const pausedAt = (() => {
    if (session?.status === 'running') return undefined
    for (let i = flow.length - 1; i >= 0; i--) {
      if (flow[i].kind === 'user') return undefined
      if (isPause(flow[i])) return flow[i].id
    }
    return undefined
  })()
  const staged = queued[0]?.kind === 'user' && !!queued[0].held
  const queuedHint = staged
    ? 'Staged, not sent: the lab reads none of this until you press Send or write a message'
    : `Queued${queued[0]?.kind === 'user' && (queued[0].parts?.length ?? 0) > 1 ? ', read as one message' : ''}: ${running ? 'it reads this after the step it is on' : status === 'waiting' ? 'it reads this once you have answered' : 'it goes with your next message'}`
  // in the order they were made: the session keeps them so (each kind has its own numbers)
  const imageIds = Object.keys(images)
  const reviewed = imageIds.filter((id) => images[id].review).length
  const streaming = stream && (stream.text.trim() || stream.thinking.trim()) && !items.some((i) => i.id === stream.itemId) ? stream : undefined
  const toolRunning = items.some((i) => i.kind === 'tool' && i.status === 'running')
  // the open question is the app's own, before a delete
  const confirming = status === 'waiting' && items.some((i) => i.kind === 'question' && i.confirm && i.answer === undefined)
  const peg = session?.peg
  const replying = !!peg?.open
  const modelName = session?.model || setup?.config.orchestratorModel || ''
  // which provider serves this chat, and how it is doing (LabOffers)
  const offers = useLabOffers(session?.id, session?.offer, running)
  const [offersOpen, setOffersOpen] = useState(false)
  const subtitle = running
    ? 'Working…'
    : status === 'waiting'
      ? 'Waiting for your answer'
      : downloading
        ? 'Waiting for downloads'
        : noModel
          ? 'No model chosen yet'
          : talkOnly
            ? `Conversation only${modelName ? ` · ${modelName}` : ''}`
            : modelName

  return (
    <div className="lab-wrap">
      <div className={`chat lab ${session?.peg ? 'pegged' : ''}`}>
        <header className="chat-head">
          {layout !== 'desktop' && (
            <button className="icon-btn menu-btn" title="Menu" aria-label="Open menu" onClick={() => set({ navOpen: true })}>
              <Menu size={18} />
            </button>
          )}
          <div className={`lab-badge ${running ? 'busy' : ''}`}>
            <FlaskConical size={18} />
          </div>
          <div className="chat-head-text">
            {renaming && session ? (
              <input
                className="input title-input"
                autoFocus
                defaultValue={session.title}
                onBlur={(e) => {
                  setRenaming(false)
                  void window.api.lab.rename(session.id, e.target.value).catch((err) => toast(errorText(err)))
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            ) : (
              <div className="chat-title" onDoubleClick={() => session && setRenaming(true)} title={session ? 'Double-click to rename' : undefined}>
                Lab {session && <span className="muted">· {session.title}</span>}
              </div>
            )}
            <div className="chat-sub muted">
              {subtitle}
              {session && !noModel && <OfferChip view={offers.view} pin={session.offer} onOpen={() => setOffersOpen(true)} />}
            </div>
          </div>
          <div className="row gap-sm head-actions">
            <HintButton id="lab" />
            <button
              className={`lab-private-switch lab-talk-switch ${talkOnly ? 'on' : ''}`}
              role="switch"
              aria-checked={talkOnly}
              title={
                talkOnly
                  ? "Conversation only is on: each call sends just what you and the model said to each other. The lab's instructions, notes and tools stay out (about 55k tokens a call), and so do tool results, pictures and the records of turns sent from a chat. The model cannot use tools. Click to give it everything again from the next message."
                  : "Conversation only is off: each call sends the lab's instructions, notes and tools along with the whole conversation. Click to send just what you and the model said to each other, to talk a thing through for a fraction of the tokens (the model cannot use tools then)."
              }
              onClick={toggleTalk}
            >
              <MessagesSquare size={14} />
              <span>Talk only</span>
            </button>
            {/* one switch for everything that is not tagged public, on this device (the same one is in a chat's header): the pictures stay where they are, blanked out in grey */}
            <PrivateSwitch />
            <button
              className={`icon-btn ${reviewing ? 'on' : ''}`}
              title={imageIds.length ? `Review the images (${reviewed} of ${imageIds.length} reviewed)` : 'Review the images: none in this session yet'}
              disabled={!imageIds.length}
              onClick={() => setReviewing(reviewing ? undefined : imageIds[imageIds.length - 1])}
            >
              <ClipboardCheck size={16} />
            </button>
            <button className="icon-btn" title="New session" onClick={() => set({ labSession: undefined })}>
              <Plus size={16} />
            </button>
            <button className="icon-btn" title="Lab settings" onClick={() => openSettings('lab')}>
              <SlidersHorizontal size={16} />
            </button>
          </div>
        </header>
        {/* a phone's header has no room for it under the title, so it gets a line of its own there */}
        {layout === 'phone' && session && !noModel && (
          <div className="lab-offer-strip">
            <OfferChip view={offers.view} pin={session.offer} onOpen={() => setOffersOpen(true)} />
          </div>
        )}

        <div
          className="messages"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          <div className="messages-inner lab-items" ref={inner}>
            <Hint id="lab" className="hint-in-list" />
            {noModel && (
              <div className="lab-setup-card">
                <div>
                  <strong>Choose the model that runs the lab.</strong>
                  <div className="muted small">It needs tool calling, and image input if it should look at the renders itself.</div>
                </div>
                <button className="btn primary small" onClick={() => openSettings('lab')}>
                  Lab settings
                </button>
              </div>
            )}
            {noCivitai && (
              <div className="lab-setup-card civitai">
                <div>
                  <strong>Add a Civitai token so the lab can download from Civitai.</strong>
                  <div className="muted small">
                    Without one the lab can search Civitai, but Civitai refuses many of its downloads, adult models among them, and many add-ons (LoRAs) and checkpoints are only there. The token comes with a free Civitai account.
                  </div>
                </div>
                <div className="row gap-sm">
                  <button className="btn ghost small" onClick={civitaiLater}>
                    Not now
                  </button>
                  <button className="btn ghost small" onClick={() => set({ guideOpen: 'civitai' })}>
                    How to get one
                  </button>
                  <button className="btn primary small" onClick={() => openSettings('connections')}>
                    Add a token
                  </button>
                </div>
              </div>
            )}
            {items.length === 0 && !labSession && (
              <div className="lab-empty">
                <FlaskConical size={26} />
                <h3>What should the lab do?</h3>
                <p className="muted">
                  The orchestrator finds and downloads models, validates LoRAs, renders tests and judges them. You can stop it, answer its questions, or write while it works: it picks your message up after the step it is on.
                </p>
                <div className="lab-examples">
                  <SetupStarters onPick={setDraft} />
                  {EXAMPLES.map((x) => (
                    <button key={x} className="lab-example" onClick={() => setDraft(x)}>
                      {x}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {grouped(flow).map((e) =>
              'steps' in e ? (
                <StepGroup key={e.key} steps={e.steps} progress={progress} onAnswer={onAnswer} {...shared} />
              ) : (
                <ItemView key={e.key} item={e.item} progress={e.item.kind === 'tool' ? progress[e.item.id] : undefined} onAnswer={onAnswer} onDecide={onDecide} pausedNow={e.item.id === pausedAt} {...shared} />
              )
            )}
            {streaming && (
              <div className="lab-assistant live">
                {streaming.thinking.trim() && <Thinking text={streaming.thinking} live={!streaming.text.trim()} />}
                {streaming.text.trim() && <LabText text={streaming.text} {...shared} />}
              </div>
            )}
            {running && !streaming && !toolRunning && (
              <div className="lab-working">
                <Loader2 size={14} className="spin" /> Thinking…
              </div>
            )}
            {queued.map((item) => (
              <ItemView key={item.id} item={item} onAnswer={onAnswer} hint={queuedHint} onUnqueue={onUnqueue} onSendQueued={onSendQueued} {...shared} />
            ))}
            {/* always the last thing in the chat, so that staying at the bottom keeps it in view */}
            {session && (running || status === 'waiting') && <LiveSpent account={session.account} />}
          </div>
        </div>

        <div className="lab-foot">
          {peg && <Peg peg={peg} onToggle={() => pegAct(peg.open ? 'close' : 'open')} onDismiss={() => pegAct('dismiss')} {...shared} />}
          <Transfers transfers={transfers} onCancel={onCancelDownload} />
          <div className={`composer ${replying ? 'replying' : ''}`}>
            <textarea
              ref={input}
              className="composer-input"
              placeholder={
                replying
                  ? 'Your answer to the pegged message…'
                  : status === 'waiting'
                    ? confirming
                      ? 'Yes, no, or a question about it…'
                      : 'Your answer…'
                    : running
                      ? 'Write while it works: it reads this after the step it is on…'
                      : talkOnly
                        ? 'Talk it through: only the conversation is sent, and it has no tools…'
                        : touch
                        ? 'Tell the lab what to do…'
                        : 'Tell the lab what to do…   (Enter to send · Shift+Enter for a new line)'
              }
              enterKeyHint="send"
              value={draft}
              rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !touch) {
                  e.preventDefault()
                  // an empty box sends the staged reviews alone
                  if (!draft.trim() && staged) onSendQueued()
                  else void send(draft, true)
                }
                if (e.key === 'Escape' && running) stop()
              }}
            />
            {running && (
              <button className="send-btn stop" title="Stop (Esc)" onClick={stop}>
                <Square size={16} />
              </button>
            )}
            <button
              className="send-btn"
              title={!draft.trim() && staged ? 'Send your staged reviews' : replying ? 'Send as your answer to the pegged message' : running ? 'Queue this message' : staged ? 'Send, with your staged reviews' : 'Send'}
              disabled={!draft.trim() && !staged}
              onClick={() => (!draft.trim() && staged ? onSendQueued() : void send(draft, true))}
            >
              <Send size={17} />
            </button>
          </div>
        </div>

      </div>
      {offersOpen && session && <OffersDialog sessionId={session.id} view={offers.view} reload={offers.reload} onClose={() => setOffersOpen(false)} />}
      {reviewing && session && (
        <LabReview
          sessionId={session.id}
          images={images}
          imageId={reviewing}
          live={progress[items.find((i) => i.kind === 'tool' && i.status === 'running' && i.images?.includes(reviewing))?.id ?? '']}
          onPick={onPick}
          onSaved={applyImage}
          onHide={onHide}
          onRate={onRate}
          onClose={() => setReviewing(undefined)}
        />
      )}
    </div>
  )
}
