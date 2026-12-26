/** Browser side of /api/live/generate-banner: start the job, then poll it. */
export class BannerError extends Error {}

interface Answer {
  data?: { jobId?: string; image?: string };
  error?: string;
}

const POLL_MS = 5000;
/** Longer than the network's usual queue plus drawing time. */
const GIVE_UP_MS = 45 * 60_000;

export async function generateBanner(
  body: {
    format?: 'live' | 'channel';
    subject?: string;
    description?: string | undefined;
    prompt?: string | undefined;
  },
  opts: { fetchImpl?: typeof fetch; pollMs?: number } = {}
): Promise<string> {
  const get = opts.fetchImpl ?? fetch;
  const url = '/api/live/generate-banner';
  const read = async (res: Response): Promise<NonNullable<Answer['data']>> => {
    const answer = (await res.json().catch(() => ({}))) as Answer;
    if (!res.ok || !answer.data)
      throw new BannerError(answer.error ?? `Request failed (${String(res.status)})`);
    return answer.data;
  };
  const { jobId } = await read(
    await get(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  if (!jobId) throw new BannerError('Could not start the banner job');
  const until = Date.now() + GIVE_UP_MS;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? POLL_MS));
    const { image } = await read(await get(`${url}?job=${jobId}`));
    if (image) return image;
  }
  throw new BannerError('The banner took too long. Please try again later.');
}
