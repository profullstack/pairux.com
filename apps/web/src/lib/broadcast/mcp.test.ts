import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AgentBroadcast from '@/lib/agent-broadcast';

const USER = '11111111-1111-4111-8111-111111111111';
const SESSION = '44444444-4444-4444-8444-444444444444';

const lib = vi.hoisted(() => ({
  startBroadcast: vi.fn(),
  heartbeatBroadcast: vi.fn(),
  endBroadcast: vi.fn(),
  listBroadcastChannels: vi.fn(),
  announceBroadcast: vi.fn(),
  stopBroadcastRestream: vi.fn(),
  livekitConfig: vi.fn(),
}));

vi.mock('@/lib/agent-broadcast', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentBroadcast>();
  return { ...actual, ...lib };
});
vi.mock('@/lib/supabase/service', () => ({ serviceClient: () => ({ db: true }) }));
vi.mock('@/lib/ice-servers', () => ({
  getIceServers: () => Promise.resolve([{ urls: 'stun:x' }]),
}));

import { BroadcastError } from '@/lib/agent-broadcast';
import {
  BROADCAST_TOOLS,
  BROADCAST_TOOL_NAMES,
  BroadcastToolError,
  callBroadcastTool,
} from './mcp';

const LIVEKIT = { apiKey: 'k', apiSecret: 's', url: 'wss://sfu.test' };

beforeEach(() => {
  for (const fn of Object.values(lib)) fn.mockReset();
  lib.livekitConfig.mockReturnValue(LIVEKIT);
});

describe('BROADCAST_TOOLS', () => {
  it('registers the four go-live tools', () => {
    expect([...BROADCAST_TOOL_NAMES]).toEqual([
      'list_channels',
      'go_live',
      'live_heartbeat',
      'end_live',
    ]);
    const goLive = BROADCAST_TOOLS.find((t) => t.name === 'go_live');
    expect(goLive?.inputSchema).toMatchObject({ required: ['channel', 'title'] });
    expect(BROADCAST_TOOLS.find((t) => t.name === 'end_live')?.annotations.destructiveHint).toBe(
      true
    );
  });
});

describe('callBroadcastTool', () => {
  it('goes live as the token user, with their own marker', async () => {
    const broadcast = {
      sessionId: SESSION,
      joinCode: 'ABC234',
      roomName: `session-${SESSION}`,
      url: LIVEKIT.url,
      token: 'jwt',
      liveUrl: 'https://pairux.com/l/ABC234',
      channelUrl: 'https://pairux.com/@moshcoding',
    };
    const started = { broadcast, channel: { id: 'c' }, subject: 'Ep 1' };
    lib.startBroadcast.mockResolvedValue(started);
    const result = await callBroadcastTool(USER, 'go_live', {
      channel: '@MoshCoding',
      title: 'Ep 1',
    });
    expect(result).toEqual({ ...broadcast, iceServers: [{ urls: 'stun:x' }] });
    const [, agent, input, livekit] = lib.startBroadcast.mock.calls[0] as unknown[];
    expect(agent).toEqual({ id: `user:${USER}`, name: 'MCP', ownerUserId: USER });
    expect(input).toEqual({ channel: 'moshcoding', title: 'Ep 1' });
    expect(livekit).toEqual(LIVEKIT);
    expect(lib.announceBroadcast).toHaveBeenCalledWith(USER, started);
  });

  it('heartbeats and ends with the same user marker only', async () => {
    lib.heartbeatBroadcast.mockResolvedValue({ live: true });
    lib.endBroadcast.mockResolvedValue({ ended: true });
    expect(await callBroadcastTool(USER, 'live_heartbeat', { sessionId: SESSION })).toEqual({
      live: true,
    });
    expect(await callBroadcastTool(USER, 'end_live', { sessionId: SESSION })).toEqual({
      ended: true,
    });
    expect(lib.heartbeatBroadcast.mock.calls[0]?.[1]).toMatchObject({ id: `user:${USER}` });
    expect(lib.endBroadcast.mock.calls[0]?.[1]).toMatchObject({ id: `user:${USER}` });
    expect(lib.stopBroadcastRestream).toHaveBeenCalledWith(SESSION);
  });

  it("turns someone else's broadcast (404) into a tool error and stops nothing", async () => {
    lib.endBroadcast.mockRejectedValue(new BroadcastError('No broadcast of yours by that id', 404));
    await expect(callBroadcastTool(USER, 'end_live', { sessionId: SESSION })).rejects.toThrow(
      BroadcastToolError
    );
    expect(lib.stopBroadcastRestream).not.toHaveBeenCalled();
  });

  it('rejects bad input as tool errors', async () => {
    await expect(callBroadcastTool(USER, 'end_live', { sessionId: 'nope' })).rejects.toThrow(
      /sessionId/
    );
    await expect(callBroadcastTool(USER, 'go_live', { channel: 'x' })).rejects.toThrow(
      BroadcastToolError
    );
    expect(lib.startBroadcast).not.toHaveBeenCalled();
  });

  it('says so when LiveKit is not configured', async () => {
    lib.livekitConfig.mockReturnValue(null);
    await expect(callBroadcastTool(USER, 'go_live', { channel: 'a', title: 'b' })).rejects.toThrow(
      /not configured/
    );
  });

  it('lists channels for the token user', async () => {
    lib.listBroadcastChannels.mockResolvedValue([
      { handle: 'moshcoding', name: 'Moshcoding', url: 'https://pairux.com/@moshcoding' },
    ]);
    expect(await callBroadcastTool(USER, 'list_channels', {})).toEqual({
      channels: [
        { handle: 'moshcoding', name: 'Moshcoding', url: 'https://pairux.com/@moshcoding' },
      ],
    });
    expect(lib.listBroadcastChannels).toHaveBeenCalledWith({ db: true }, USER);
  });
});
