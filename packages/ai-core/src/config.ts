/**
 * Provider defaults. The `anthropic` provider only ever runs on a key the user
 * brings: we hold no paid provider keys. AI we pay for runs on c0mpute.
 */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-haiku-4-5';
export const DEFAULT_OLLAMA_MODEL = 'llama3.1';
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
/** Infernet's OpenAI-compatible endpoint for c0mpute (opt-in; see providers/c0mpute.ts). */
export const DEFAULT_C0MPUTE_BASE_URL = 'https://infernetprotocol.com/v1';
/** The Infernet house model that answers fastest. */
export const DEFAULT_C0MPUTE_MODEL = 'eriktonon/qwen3.8-uncensored:9b';
export const DEFAULT_MAX_TOKENS = 2048;
export const DEFAULT_MAX_CLIPS = 6;
