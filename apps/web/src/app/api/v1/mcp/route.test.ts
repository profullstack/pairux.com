import { describe, expect, it, vi } from 'vitest';
import type * as BroadcastMcp from '@/lib/broadcast/mcp';

const USER = '11111111-1111-4111-8111-111111111111';

vi.mock('@/lib/request-user', () => ({
  requestUser: (request: Request) =>
    Promise.resolve(request.headers.get('authorization') ? { id: USER } : null),
}));
const callBroadcastTool = vi.hoisted(() => vi.fn());
vi.mock('@/lib/broadcast/mcp', async (importOriginal) => ({
  ...(await importOriginal<typeof BroadcastMcp>()),
  callBroadcastTool,
}));

import { POST } from './route';

const rpc = (body: object, auth = 'Bearer pux_at_test') =>
  POST(
    new Request('https://pairux.com/api/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: auth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
    })
  );

describe('POST /api/v1/mcp', () => {
  it('lists the go-live tools', async () => {
    const res = await rpc({ method: 'tools/list' });
    const body = (await res.json()) as { result: { tools: { name: string }[] } };
    const names = body.result.tools.map((t) => t.name);
    for (const name of ['list_channels', 'go_live', 'live_heartbeat', 'end_live'])
      expect(names).toContain(name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('routes go_live to the broadcast tools as the token user', async () => {
    callBroadcastTool.mockResolvedValue({ sessionId: 's', token: 'jwt' });
    const res = await rpc({
      method: 'tools/call',
      params: { name: 'go_live', arguments: { channel: 'moshcoding', title: 'Ep 1' } },
    });
    const body = (await res.json()) as { result: { structuredContent: unknown } };
    expect(callBroadcastTool).toHaveBeenCalledWith(USER, 'go_live', {
      channel: 'moshcoding',
      title: 'Ep 1',
    });
    expect(body.result.structuredContent).toEqual({ sessionId: 's', token: 'jwt' });
  });

  it('is a 401 without a credential', async () => {
    expect((await rpc({ method: 'tools/list' }, '')).status).toBe(401);
  });
});
