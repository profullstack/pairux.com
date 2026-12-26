/**
 * The one door to c0mpute, the network our AI runs on (through Infernet's
 * OpenAI-compatible API). There is no paid fallback: when a model fails or is
 * too slow the next c0mpute model is tried, then the caller gets a clear error.
 *
 * The models are small, so callers ask one small question at a time and check
 * the answer: `c0mputeJson` takes the JSON out of whatever prose surrounds it
 * and validates it before returning.
 */
import type { z } from 'zod/v4';

const DEFAULT_MODELS = [
  'eriktonon/qwen3.8-uncensored:9b',
  'huihui_ai/qwen3.5-abliterated:9b',
  'qwen3:8b',
  'devstral:24b',
];
/** Answer in about a second: live speech cannot wait for the larger ones. */
const FAST_MODELS = [
  'qwen3:8b',
  'qwen3:4b-instruct-2507-q4_K_M',
  'huihui_ai/qwen3.5-abliterated:9b',
];

const list = (value: string | undefined, fallback: string[]): string[] => {
  const named = (value ?? '')
    .split(',')
    .map((one) => one.trim())
    .filter(Boolean);
  return named.length ? named : fallback;
};
export const c0mputeModels = () => list(process.env.C0MPUTE_MODELS, DEFAULT_MODELS);
export const c0mputeFastModels = () => list(process.env.C0MPUTE_FAST_MODELS, FAST_MODELS);
export const c0mputeUrl = () =>
  (process.env.C0MPUTE_URL ?? 'https://infernetprotocol.com').replace(/\/+$/, '');
export const c0mputeConfigured = () => Boolean(process.env.C0MPUTE_API_KEY);
export const c0mputeHeaders = (): Record<string, string> => ({
  'content-type': 'application/json',
  authorization: `Bearer ${process.env.C0MPUTE_API_KEY ?? ''}`,
});

export class C0mputeError extends Error {
  constructor(
    message: string,
    readonly status = 503
  ) {
    super(message);
  }
}

export interface C0mputeRequest {
  system: string;
  user: string;
  maxTokens?: number;
  models?: string[];
  /** For one model's answer; the next model is tried after it. */
  timeoutMs?: number;
  /** For all models together. */
  deadline?: number;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch;
}

/** Pull the JSON object out of a chat reply (models fence it or talk around it). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The model did not answer with JSON.');
  return JSON.parse(body.slice(start, end + 1)) as unknown;
}

async function ask(request: C0mputeRequest, model: string, timeoutMs: number): Promise<string> {
  const timeout = AbortSignal.timeout(Math.ceil(timeoutMs));
  const response = await (request.fetchImpl ?? fetch)(`${c0mputeUrl()}/v1/chat/completions`, {
    method: 'POST',
    headers: c0mputeHeaders(),
    body: JSON.stringify({
      model,
      max_tokens: request.maxTokens ?? 1500,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
    }),
    signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 200);
    throw new C0mputeError(`HTTP ${String(response.status)} ${detail}`.trim(), response.status);
  }
  const body = (await response.json()) as {
    choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  };
  const choice = body.choices?.[0];
  if (choice?.finish_reason === 'length') throw new C0mputeError('the answer was cut off');
  const text = (choice?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!text) throw new C0mputeError('the answer was empty');
  return text;
}

/** Ask each model in turn until `read` accepts an answer. */
export async function c0mpute<T>(
  request: C0mputeRequest,
  read: (text: string) => T
): Promise<{ value: T; model: string }> {
  if (!c0mputeConfigured()) throw new C0mputeError('AI is not configured on this server.');
  const problems: string[] = [];
  for (const model of request.models ?? c0mputeModels()) {
    const left = (request.deadline ?? Infinity) - Date.now();
    if (left < 500) break;
    try {
      const text = await ask(request, model, Math.min(left, request.timeoutMs ?? 90_000));
      return { value: read(text), model };
    } catch (error) {
      if (request.signal?.aborted) throw error;
      problems.push(`${model}: ${error instanceof Error ? error.message : String(error)}`);
      // A bad key or an empty balance is the same for every model.
      if (error instanceof C0mputeError && [401, 402, 403].includes(error.status)) break;
    }
  }
  console.warn(JSON.stringify({ event: 'c0mpute_failed', problems }).slice(0, 1000));
  throw new C0mputeError(`c0mpute could not answer: ${problems.join(' | ') || 'out of time'}`);
}

/** One JSON object, validated. `shape` is an example (or a JSON schema) the model follows. */
export function c0mputeJson<T>(
  request: C0mputeRequest & { schema: z.ZodType<T>; shape: string }
): Promise<{ value: T; model: string }> {
  return c0mpute(
    {
      ...request,
      system: `${request.system}\n\nAnswer with one JSON object only, in exactly this shape:\n${request.shape}`,
    },
    (text) => {
      const parsed = request.schema.safeParse(extractJson(text));
      if (!parsed.success) throw new Error('the answer was in the wrong shape');
      return parsed.data;
    }
  );
}
