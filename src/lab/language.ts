/**
 * Some models (GLM among them) drift into Chinese in the middle of a session. Everything the
 * orchestrator writes is read by English-language models (the image model, the caption writer) or by
 * the owner, so drift is caught where it would do harm.
 */

const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g
const LETTER = /\p{L}/gu

/** Share of a text's letters that are Chinese, Japanese or Korean script. */
export function cjkShare(text: string): number {
  const letters = text.match(LETTER)?.length ?? 0
  return letters ? (text.match(CJK)?.length ?? 0) / letters : 0
}

/** A text that is, in good part, not English: more than a quoted name or a tag. */
export const notEnglish = (text: string): boolean => (text.match(CJK)?.length ?? 0) >= 6 && cjkShare(text) > 0.15

/** Tool arguments as plain text: a model may write non-ASCII characters as \u escapes, which hides them. */
export function plainArguments(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json))
  } catch {
    return json
  }
}

/** Tools whose arguments may rightly be in another language (searching Civitai for a Japanese tag) or carry no prose. */
export const ANY_LANGUAGE = new Set(['civitai_search', 'civitai_model', 'civitai_examples', 'civitai_image', 'civitai_download', 'hf_files', 'hf_download', 'hf_search', 'hf_model', 'web_search', 'web_page', 'repo_search', 'repo_read', 'repo_files', 'load_image', 'chats', 'chat_turns', 'chat_turn', 'chat_turn_flow', 'view_image', 'text_models', 'set_text_models', 'chat_direct', 'ollama', 'ollama_setup', 'ollama_pull', 'ollama_delete', 'ollama_library', 'tool_help', 'disk_space', 'resources', 'download_start', 'downloads', 'download_cancel'])

export const SAY_IT_IN_ENGLISH = '(automatic) Your last message was not in English. Write the same message again, in English only.'
export const KEEP_TO_ENGLISH = '(automatic) Keep to English: your messages, your reasoning and everything you put into tool calls.'
export const ARGUMENTS_IN_ENGLISH =
  'Not run: the arguments are not in English. Captions, rule text, notes, questions and change requests are read by English-language models and by the owner. Send the call again in English.'
