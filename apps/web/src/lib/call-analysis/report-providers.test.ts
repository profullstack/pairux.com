import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ReportUnavailableError,
  checkedTime,
  reportSchema,
  transcriptWindows,
  writeReport,
  type ReportInput,
} from './report';

const segments = [
  { startMs: 0, endMs: 5000, speaker: null, text: 'Tell me about yourself?' },
  { startMs: 65_000, endMs: 70_000, speaker: null, text: 'I will send the deck on Friday.' },
];
const input: ReportInput = {
  kind: 'interview',
  title: 'Test',
  hostName: 'Anthony',
  source: 'web',
  segments,
  metrics: { durationMs: 70_000, talkMs: 10_000, silenceShare: 80, speakers: [], topFillers: [] },
};

const answers = [
  {
    summary: 'An opening question.',
    strengths: [{ title: 'Clear', detail: 'Open question', at: '[0:00]' }],
    improvements: [{ title: 'Vague', detail: 'No goal', suggestion: 'Say it', at: '9:59' }],
    keyMoments: [
      { at: '1:05', label: 'Promise' },
      { at: '7:77', label: 'Invented' },
    ],
    actionItems: [{ task: 'Send the deck', owner: 'null' }],
  },
  { headline: 'Solid', score: '7.4', summary: 's', practiceNext: ['a', 'b', 'c', 'd'] },
  { pace: 'p', clarity: 'c', confidence: 'c', fillerWords: 'f', listening: 'l' },
  { points: [{ title: 'Q1', detail: 'd', at: '' }] },
];
const reply = (value: unknown) =>
  new Response(
    JSON.stringify({ choices: [{ message: { content: `Here: ${JSON.stringify(value)}` } }] })
  );

beforeEach(() => {
  vi.stubEnv('C0MPUTE_API_KEY', 'ik_test');
  vi.stubEnv('C0MPUTE_MODELS', 'one,two');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('writeReport on c0mpute', () => {
  it('builds a valid report from small answers and checks quoted times', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    answers.forEach((one) => fetchImpl.mockResolvedValueOnce(reply(one)));
    const { report, model } = await writeReport(input, { fetchImpl });
    expect(reportSchema.parse(report)).toEqual(report);
    expect(model).toBe('one');
    expect(report.overallScore).toBe(7);
    expect(report.strengths[0]?.atMs).toBe(0);
    expect(report.improvements[0]?.atMs).toBeNull();
    expect(report.keyMoments).toEqual([{ atMs: 65_000, label: 'Promise' }]);
    expect(report.actionItems).toEqual([{ task: 'Send the deck', owner: null }]);
    expect(report.practiceNext).toHaveLength(3);
  });

  it('waits instead of failing when every model is down', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('busy', { status: 503 }))
    );
    await expect(writeReport(input, { fetchImpl })).rejects.toBeInstanceOf(ReportUnavailableError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reads long calls in windows without losing a line', () => {
    const long = Array.from({ length: 400 }, (_, i) => ({
      startMs: i * 1000,
      endMs: i * 1000 + 900,
      speaker: null,
      text: 'word '.repeat(20),
    }));
    const windows = transcriptWindows(long);
    expect(windows.length).toBeGreaterThan(1);
    expect(windows.flat()).toEqual(long);
  });

  it('accepts only times that exist in the transcript', () => {
    expect(checkedTime('[1:05]', segments)).toBe(65_000);
    expect(checkedTime('3:00', segments)).toBeNull();
    expect(checkedTime('', segments)).toBeNull();
  });
});
