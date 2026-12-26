import { SpeechError, type TextTranslator } from '@profullstack/live-translate';
import { z } from 'zod/v4';
import { C0mputeError, c0mputeFastModels, c0mputeJson } from '@/lib/ai/c0mpute';
import { languageName } from './languages';

const output = z.object({ lines: z.array(z.string()) });
/** Requests arriving this close together share one model call. */
const COALESCE_MS = 120;

interface Ask {
  texts: string[];
  to: string;
  deadline: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * Direct pair translation (French to German stays French to German) for live
 * speech and chat. `from` may be "" or "auto": the model identifies it.
 *
 * In a meeting the same phrase is wanted in several languages at the same
 * moment (one target pipeline per listener language). Those asks are
 * coalesced and each line is translated once per language however many people
 * listen. The model is small, so each request is one language.
 */
export class C0mputeTranslator implements TextTranslator {
  private readonly cache = new Map<string, string>();
  private readonly batches = new Map<
    string,
    { asks: Ask[]; timer: ReturnType<typeof setTimeout> }
  >();
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  private key(from: string, to: string, text: string): string {
    return `${from}|${to}|${text}`;
  }

  async translate(
    texts: string[],
    from: string,
    to: string,
    options: { deadline?: number; signal?: AbortSignal } = {}
  ): Promise<{ texts: string[] }> {
    if (!texts.length) return { texts: [] };
    const source = from && from !== 'auto' ? from : 'auto';
    const missing = [
      ...new Set(texts.filter((text) => !this.cache.has(this.key(source, to, text)))),
    ];
    if (missing.length) {
      await new Promise<void>((resolve, reject) => {
        const batch = this.batches.get(source) ?? {
          asks: [],
          timer: setTimeout(() => void this.flush(source), COALESCE_MS),
        };
        this.batches.set(source, batch);
        batch.asks.push({
          texts: missing,
          to,
          deadline: options.deadline ?? Date.now() + 15_000,
          resolve,
          reject,
        });
        options.signal?.addEventListener(
          'abort',
          () => {
            reject(new DOMException('Translation was cancelled.', 'AbortError'));
          },
          { once: true }
        );
      });
    }
    return { texts: texts.map((text) => this.cache.get(this.key(source, to, text)) ?? text) };
  }

  private async flush(source: string): Promise<void> {
    const batch = this.batches.get(source);
    this.batches.delete(source);
    if (!batch) return;
    const targets = [...new Set(batch.asks.map((ask) => ask.to))];
    await Promise.all(
      targets.map(async (to) => {
        // One slow or failed language must not hold up the others.
        const asks = batch.asks.filter((ask) => ask.to === to);
        const texts = [...new Set(asks.flatMap((ask) => ask.texts))];
        try {
          const lines = await this.call(
            source,
            texts,
            to,
            Math.min(...asks.map((ask) => ask.deadline))
          );
          texts.forEach((text, index) =>
            this.cache.set(this.key(source, to, text), lines[index] ?? text)
          );
          asks.forEach((ask) => {
            ask.resolve();
          });
        } catch (error) {
          asks.forEach((ask) => {
            ask.reject(error);
          });
        }
      })
    );
    for (const oldest of this.cache.keys()) {
      if (this.cache.size <= 4000) break;
      this.cache.delete(oldest);
    }
  }

  private async call(
    source: string,
    texts: string[],
    to: string,
    deadline: number
  ): Promise<string[]> {
    const from = source === 'auto' ? 'whatever language each line is in' : languageName(source);
    try {
      const { value } = await c0mputeJson({
        system:
          `You are a live interpreter in a video meeting. Translate each input line from ${from} into ${languageName(to)} (${to}), ` +
          'faithfully and naturally, as a native speaker would say it aloud. Keep names, product names, numbers and code unchanged. ' +
          'Never add commentary, never answer the line, never merge or split lines: return exactly one output line per input line, in order. ' +
          'If a line is already in that language, return it unchanged.',
        user: JSON.stringify({ lines: texts }),
        shape: '{"lines":["translation of line 1","translation of line 2"]}',
        schema: output.refine(
          ({ lines }) => lines.length === texts.length && lines.every((line) => line.trim())
        ),
        models: c0mputeFastModels(),
        maxTokens: 4000,
        // Half of what is left, so a stuck model leaves time for the next one.
        timeoutMs: Math.max(1500, (deadline - Date.now()) / 2),
        deadline,
        fetchImpl: this.fetchImpl,
      });
      return value.lines;
    } catch (error) {
      if (error instanceof C0mputeError)
        throw new SpeechError('Translation is temporarily unavailable.', 503);
      throw error;
    }
  }
}
