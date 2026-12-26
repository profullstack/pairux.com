import { createClient, getAuthenticatedUser } from '@/lib/supabase/server';
import { successResponse, errorResponse, handleApiError } from '@/lib/api';
import { c0mputeConfigured, c0mputeHeaders, c0mputeUrl } from '@/lib/ai/c0mpute';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Banners are drawn on the c0mpute network. One takes minutes, not seconds, so
 * this is a job: POST starts it and answers 202 { jobId }, then
 * GET ?job=<id> answers 202 { status, etaSeconds } while it is drawn and
 * 200 { image } (a PNG data URL) once. The client cover-crops it to the target
 * size (16:9 live thumbnail / 6:1 channel header).
 *
 * Body: { subject?: string, description?: string, prompt?: string,
 *         format?: 'live' | 'channel' }
 * The network draws from text only, so the current banner is not an input.
 */
type Format = 'live' | 'channel';
const FORMATS: Record<Format, string> = {
  live: 'Widescreen cover image for a live developer stream',
  channel: 'Ultra-wide channel header banner, key subject in the horizontal center band',
};

interface Body {
  subject?: string;
  description?: string;
  prompt?: string;
  format?: Format;
}

function buildPrompt(body: Body): string {
  const title = (body.subject ?? '').trim().slice(0, 200) || 'a live coding session';
  const about = (body.description ?? '').trim().slice(0, 500);
  const wish = (body.prompt ?? '').trim().slice(0, 500);
  return [
    `${FORMATS[body.format === 'channel' ? 'channel' : 'live']}.`,
    wish ? `${wish}.` : '',
    `Theme: ${title}.`,
    about ? `Context: ${about}.` : '',
    'Bold, modern, high-contrast, professional illustration. No text, no letters, no watermarks.',
  ]
    .filter(Boolean)
    .join(' ');
}

const JOB_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function refusal(res: Response, what: string): Promise<Response> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string | { message?: string };
  };
  const detail = typeof body.error === 'string' ? body.error : body.error?.message;
  console.error(`[generate-banner] c0mpute ${what} ${String(res.status)}:`, detail);
  return errorResponse(
    `Could not generate a banner. ${detail ?? 'Please try again later.'}`,
    res.status === 404 ? 404 : 502
  );
}

async function guard(): Promise<Response | null> {
  const supabase = await createClient();
  const { user, error } = await getAuthenticatedUser(supabase);
  if (error || !user) return errorResponse('Authentication required', 401);
  if (!c0mputeConfigured()) return errorResponse('Banner generation is not configured', 503);
  return null;
}

export async function POST(request: Request) {
  try {
    const denied = await guard();
    if (denied) return denied;
    const body = (await request.json().catch(() => ({}))) as Body;
    const res = await fetch(`${c0mputeUrl()}/api/chat/image`, {
      method: 'POST',
      headers: c0mputeHeaders(),
      body: JSON.stringify({ prompt: buildPrompt(body), size: 'landscape' }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return await refusal(res, 'start');
    const { id } = (await res.json()) as { id?: string };
    if (!id || !JOB_ID.test(id)) return errorResponse('Could not start the banner job', 502);
    return successResponse({ jobId: id, status: 'pending' }, 202);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function GET(request: Request) {
  try {
    const denied = await guard();
    if (denied) return denied;
    const job = new URL(request.url).searchParams.get('job') ?? '';
    if (!JOB_ID.test(job)) return errorResponse('Unknown banner job', 400);
    const res = await fetch(`${c0mputeUrl()}/api/chat/image/${job}`, {
      headers: c0mputeHeaders(),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 202) {
      const state = (await res.json().catch(() => ({}))) as { eta_s?: number };
      return successResponse({ status: 'pending', etaSeconds: state.eta_s ?? null }, 202);
    }
    if (!res.ok) return await refusal(res, 'job');
    const png = Buffer.from(await res.arrayBuffer()).toString('base64');
    return successResponse({ image: `data:image/png;base64,${png}`, source: 'c0mpute' });
  } catch (error) {
    return handleApiError(error);
  }
}
