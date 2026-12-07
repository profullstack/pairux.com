/**
 * MCP tools for going live: the signed-in user (OAuth pux_oat_ token, CLI
 * token or session) opens a live room on one of their channels and publishes
 * into it with livekit-client, e.g. p0dcasters.com/studio putting a podcast
 * on air. The same rules and code as the agent route
 * (/api/v1/agent/broadcasts, lib/agent-broadcast.ts), with the user as their
 * own broadcaster: they may ping or end only broadcasts they started here,
 * never an agent's or another person's. No AI copilot needed.
 */
import { z, ZodError } from 'zod';
import {
  BroadcastError,
  announceBroadcast,
  endBroadcast,
  heartbeatBroadcast,
  listBroadcastChannels,
  livekitConfig,
  startBroadcast,
  startBroadcastSchema,
  stopBroadcastRestream,
  userBroadcaster,
} from '@/lib/agent-broadcast';
import { getIceServers } from '@/lib/ice-servers';
import { FixedWindowRateLimiter } from '@/lib/rate-limit';
import { serviceClient } from '@/lib/supabase/service';

const tool = (
  name: string,
  title: string,
  description: string,
  inputSchema: object,
  hints: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean }
) => ({
  name,
  title,
  description,
  inputSchema,
  annotations: {
    title,
    readOnlyHint: Boolean(hints.readOnly),
    destructiveHint: Boolean(hints.destructive),
    idempotentHint: Boolean(hints.idempotent),
    openWorldHint: false,
  },
});

const sessionIdInput = {
  type: 'object',
  properties: { sessionId: { type: 'string', description: 'The sessionId go_live returned.' } },
  required: ['sessionId'],
  additionalProperties: false,
};

export const BROADCAST_TOOLS = [
  tool(
    'list_channels',
    'List my channels',
    "The PairUX channels you may go live on (your own, plus your teams' and orgs'): handle, name and public url. Pass a handle to go_live.",
    { type: 'object', properties: {}, additionalProperties: false },
    { readOnly: true, idempotent: true }
  ),
  tool(
    'go_live',
    'Go live on a channel',
    'Open a public live room on one of your channels, with you as host. Returns where to publish: url (LiveKit wss://), a publish-only token (microphone and camera, 24 h) and iceServers; connect with livekit-client and publish audio. Also returns sessionId, joinCode, roomName, liveUrl (the public listen page) and channelUrl. Call live_heartbeat with the sessionId every 30-60 s while on air (a live unseen for 90 s drops off the listings) and end_live when done; disconnecting the publisher also ends it.',
    {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          description: 'Channel handle from list_channels, with or without @.',
        },
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'What is on air.' },
        description: { type: 'string', maxLength: 5000 },
      },
      required: ['channel', 'title'],
      additionalProperties: false,
    },
    {}
  ),
  tool(
    'live_heartbeat',
    'Keep my live listed',
    'Tell PairUX your live (from go_live) is still on air. Returns { live }: false once it has ended.',
    sessionIdInput,
    { idempotent: true }
  ),
  tool(
    'end_live',
    'End my live',
    'End a live you started with go_live: the room closes and channel restreams stop.',
    sessionIdInput,
    { destructive: true, idempotent: true }
  ),
];

export const BROADCAST_TOOL_NAMES: ReadonlySet<string> = new Set(
  BROADCAST_TOOLS.map((t) => t.name)
);

/** A message the caller should see as a tool error (bad input, not found, forbidden). */
export class BroadcastToolError extends Error {}

// Same budget as the agent route: 10 lives an hour per user.
const startsByUser = new FixedWindowRateLimiter(10, 60 * 60_000);
const sessionIdSchema = z.object({ sessionId: z.guid('sessionId: the id go_live returned') });

export async function callBroadcastTool(
  userId: string,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const me = userBroadcaster(userId);
  try {
    switch (name) {
      case 'list_channels':
        return { channels: await listBroadcastChannels(serviceClient(), userId) };
      case 'go_live': {
        const input = startBroadcastSchema.parse(args);
        const livekit = livekitConfig();
        if (!livekit) throw new BroadcastToolError('Live rooms are not configured on this server.');
        const limit = startsByUser.check(userId);
        if (!limit.success)
          throw new BroadcastToolError(
            `Too many lives. Try again in ${String(limit.retryAfterSeconds)} seconds.`
          );
        const started = await startBroadcast(serviceClient(), me, input, livekit);
        announceBroadcast(userId, started);
        return { ...started.broadcast, iceServers: await getIceServers() };
      }
      case 'live_heartbeat': {
        const { sessionId } = sessionIdSchema.parse(args);
        return await heartbeatBroadcast(serviceClient(), me, sessionId);
      }
      case 'end_live': {
        const { sessionId } = sessionIdSchema.parse(args);
        const result = await endBroadcast(serviceClient(), me, sessionId);
        stopBroadcastRestream(sessionId);
        return result;
      }
      default:
        throw new BroadcastToolError(`Unknown tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof BroadcastError) throw new BroadcastToolError(error.message);
    if (error instanceof ZodError)
      throw new BroadcastToolError(
        error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')
      );
    throw error;
  }
}
