import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { C0mputeTranslator } from './translator';

const reply = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }));

beforeEach(() => {
  vi.stubEnv('C0MPUTE_API_KEY', 'ik_test');
  vi.stubEnv('C0MPUTE_FAST_MODELS', 'one,two');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('C0mputeTranslator', () => {
  it('tries the next model when a line is missing, then caches', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply('{"lines":["Hallo"]}'))
      .mockResolvedValueOnce(reply('{"lines":["Hallo","Welt"]}'));
    const translator = new C0mputeTranslator(fetchImpl);
    const want = { texts: ['Hallo', 'Welt'] };
    expect(await translator.translate(['Hello', 'World'], 'en', 'de')).toEqual(want);
    expect(await translator.translate(['Hello', 'World'], 'en', 'de')).toEqual(want);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps one failed language from failing the others', async () => {
    const fetchImpl = vi.fn<typeof fetch>((_url, init) =>
      Promise.resolve(
        (init?.body as string).includes('(de)')
          ? new Response('down', { status: 503 })
          : reply('{"lines":["Bonjour"]}')
      )
    );
    const translator = new C0mputeTranslator(fetchImpl);
    const [de, fr] = await Promise.allSettled([
      translator.translate(['Hello'], 'en', 'de'),
      translator.translate(['Hello'], 'en', 'fr'),
    ]);
    expect(de.status).toBe('rejected');
    expect(fr).toMatchObject({ status: 'fulfilled', value: { texts: ['Bonjour'] } });
  });
});
