/**
 * Speech to text for call analysis: the self-hosted Whisper server the copilot
 * already uses (COPILOT_STT_URL). Whisper does not tell speakers apart, so
 * segments carry no speaker label.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { endpoint } from '@/lib/copilot/providers';
import type { TranscriptSegment } from './metrics';

/** A 20 minute piece takes a CPU server several minutes. */
const PIECE_TIMEOUT_MS = 20 * 60_000;

interface Options {
  url?: string | null;
  model?: string;
  fetchImpl?: typeof fetch;
}

/** The speech server could not answer: the recording is fine, so try later. */
export class TranscriptionUnavailableError extends Error {}

export async function transcribePiece(
  path: string,
  offsetMs: number,
  opts: Options = {}
): Promise<TranscriptSegment[]> {
  const url = opts.url ?? endpoint(process.env.COPILOT_STT_URL, 'http://127.0.0.1:8178/v1');
  if (!url) throw new TranscriptionUnavailableError('Speech to text is turned off on this server');
  const form = new FormData();
  form.set('file', new File([await readFile(path)], basename(path), { type: 'audio/ogg' }));
  form.set('model', opts.model ?? process.env.COPILOT_STT_MODEL ?? 'Systran/faster-whisper-small');
  form.set('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  const key = process.env.COPILOT_STT_KEY;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${url}/audio/transcriptions`, {
      method: 'POST',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: form,
      signal: AbortSignal.timeout(PIECE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new TranscriptionUnavailableError(`Transcription failed: ${String(error)}`);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    const message = `Transcription failed: HTTP ${String(res.status)} ${detail}`.trim();
    throw res.status >= 500 ? new TranscriptionUnavailableError(message) : new Error(message);
  }
  const body = (await res.json()) as {
    segments?: { start?: number; end?: number; text?: string; no_speech_prob?: number }[];
  };
  return (body.segments ?? [])
    .filter((s) => s.text?.trim() && (s.no_speech_prob ?? 0) < 0.6)
    .map((s) => ({
      startMs: offsetMs + Math.round((s.start ?? 0) * 1000),
      endMs: offsetMs + Math.round((s.end ?? s.start ?? 0) * 1000),
      speaker: null,
      text: (s.text ?? '').trim(),
    }));
}

export async function transcribeAll(
  pieces: { path: string; offsetMs: number }[],
  opts: Options = {}
): Promise<TranscriptSegment[]> {
  const out: TranscriptSegment[] = [];
  for (const piece of pieces)
    out.push(...(await transcribePiece(piece.path, piece.offsetMs, opts)));
  return out;
}
