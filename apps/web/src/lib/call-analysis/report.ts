/**
 * The feedback report, written on c0mpute: structured coaching for the host
 * from the transcript and the measured delivery metrics.
 *
 * The models are small, so the call is read in windows and each question is
 * small: what happened in this stretch, then the overall score and summary,
 * then the delivery notes, then the focus for this kind of call. Code owns the
 * structure, checks every quoted time against the transcript and drops what
 * does not hold up. c0mpute's chat reads text only, so screen stills are not
 * reviewed (`visuals` is null).
 */
import { z } from 'zod/v4';
import type { CallAnalysisKind } from '@pairux/shared-types';
import { C0mputeError, c0mputeJson } from '@/lib/ai/c0mpute';
import { formatClock, type CallMetrics, type TranscriptSegment } from './metrics';

const moment = z.object({
  title: z.string(),
  detail: z.string(),
  /** Call time in ms the point refers to, when there is one. */
  atMs: z.number().nullable(),
});

export const reportSchema = z.object({
  headline: z.string(),
  overallScore: z.number(),
  summary: z.string(),
  speakers: z.array(z.object({ label: z.string(), role: z.string() })),
  strengths: z.array(moment),
  improvements: z.array(moment.extend({ suggestion: z.string() })),
  delivery: z.object({
    pace: z.string(),
    clarity: z.string(),
    confidence: z.string(),
    fillerWords: z.string(),
    listening: z.string(),
  }),
  visuals: z
    .object({
      summary: z.string(),
      suggestions: z.array(z.string()),
    })
    .nullable(),
  focus: z.object({ title: z.string(), points: z.array(moment) }),
  keyMoments: z.array(z.object({ atMs: z.number(), label: z.string() })),
  actionItems: z.array(z.object({ task: z.string(), owner: z.string().nullable() })),
  practiceNext: z.array(z.string()),
});

export type CallReport = z.infer<typeof reportSchema>;

const KIND_GUIDE: Record<CallAnalysisKind, { label: string; title: string; focus: string }> = {
  general: {
    label: 'call',
    title: 'How the call went',
    focus:
      'Cover whether the call reached its goal, how well people were heard, and what would have made it shorter or clearer.',
  },
  interview: {
    label: 'interview',
    title: 'Question by question',
    focus:
      'For each substantial question asked, one point: what was asked, how the answer landed (structure, specifics, examples, length), and a stronger way to answer it. If the host was the interviewer rather than the candidate, assess their questions and how they listened instead.',
  },
  'team-sync': {
    label: 'team sync',
    title: 'Decisions and follow-through',
    focus:
      'List the decisions reached, the open questions left hanging, and where the meeting drifted.',
  },
  presentation: {
    label: 'presentation',
    title: 'Structure and story',
    focus:
      'Assess the opening, the through-line, the transitions, and the close; note where the audience was likely lost and how questions were handled.',
  },
};

function transcriptText(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${formatClock(s.startMs)}${s.speaker ? ` ${s.speaker}` : ''}] ${s.text}`)
    .join('\n');
}

function metricsText(metrics: CallMetrics): string {
  const lines = [
    `Duration: ${formatClock(metrics.durationMs)}; nobody speaking ${String(metrics.silenceShare)}% of the time.`,
    ...metrics.speakers.map(
      (s) =>
        `${s.speaker === 'Speaker' ? 'Everyone together' : s.speaker}: ${String(s.talkShare)}% of talk time, ${String(s.words)} words at ${String(s.wordsPerMinute)} wpm, ` +
        `${String(s.fillerWords)} filler words (${String(s.fillerRate)} per 100 words), ${String(s.questions)} questions, ` +
        `${String(s.turns)} turns, longest turn ${formatClock(s.longestTurnMs)}, cut in ${String(s.interruptions)} times.`
    ),
  ];
  if (metrics.topFillers.length > 0) {
    lines.push(
      `Most used fillers: ${metrics.topFillers.map((f) => `"${f.word}" x${String(f.count)}`).join(', ')}.`
    );
  }
  return lines.join('\n');
}

export interface ReportInput {
  kind: CallAnalysisKind;
  title: string | null;
  hostName: string | null;
  source: 'web' | 'desktop' | 'mobile';
  segments: TranscriptSegment[];
  metrics: CallMetrics;
}

function contextText(input: ReportInput): string {
  return [
    input.title ? `Call title: ${input.title}` : null,
    input.hostName ? `Host: ${input.hostName}` : null,
    input.source === 'mobile'
      ? 'Captured on the host’s phone: only the host’s own microphone was recorded, so other speakers may be missing or faint.'
      : 'Captured by the host’s app: the audio includes every participant.',
    input.segments.some((one) => one.speaker)
      ? null
      : 'Voices are not told apart in this transcript: never say who spoke or how much each person spoke unless the words make it plain.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * c0mpute could not answer right now. Not the recording's fault: the job waits
 * and tries again later without using up an attempt.
 */
export class ReportUnavailableError extends Error {}

export interface WrittenReport {
  report: CallReport;
  /** Which model wrote it, e.g. "eriktonon/qwen3.8-uncensored:9b". */
  model: string;
}

const WINDOW_CHARS = 7000;
const MAX_WINDOWS = 16;

/** The transcript in stretches a small model can read, never cutting a segment. */
export function transcriptWindows(segments: TranscriptSegment[]): TranscriptSegment[][] {
  const total = transcriptText(segments).length;
  const size = Math.max(WINDOW_CHARS, Math.ceil(total / MAX_WINDOWS));
  const windows: TranscriptSegment[][] = [];
  let current: TranscriptSegment[] = [];
  let used = 0;
  for (const segment of segments) {
    const length = segment.text.length + 16;
    if (current.length && used + length > size) {
      windows.push(current);
      current = [];
      used = 0;
    }
    current.push(segment);
    used += length;
  }
  if (current.length) windows.push(current);
  return windows;
}

/** "12:34" or "1:02:03" as ms, only when the transcript has a line at that time. */
export function checkedTime(clock: string, segments: TranscriptSegment[]): number | null {
  const found = /(?:(\d+):)?(\d{1,2}):(\d{2})/.exec(clock);
  if (!found) return null;
  const at = (Number(found[1] ?? 0) * 3600 + Number(found[2]) * 60 + Number(found[3])) * 1000;
  const line = segments.find((one) => Math.abs(one.startMs - at) < 1500);
  return line ? line.startMs : null;
}

const text = z.string().trim();
const point = z.object({ title: text.min(1), detail: text.min(1), at: text.default('') });
const windowSchema = z.object({
  summary: text.min(1),
  strengths: z.array(point).default([]),
  improvements: z.array(point.extend({ suggestion: text.default('') })).default([]),
  keyMoments: z.array(z.object({ at: text, label: text.min(1) })).default([]),
  actionItems: z
    .array(z.object({ task: text.min(1), owner: text.nullable().default(null) }))
    .default([]),
});
const overallSchema = z.object({
  headline: text.min(1),
  score: z.coerce.number().min(1).max(10),
  summary: text.min(1),
  practiceNext: z.array(text.min(1)).min(1),
});
const deliverySchema = reportSchema.shape.delivery;
const focusSchema = z.object({ points: z.array(point).min(1) });

const NOBODY =
  /^(|none|null|n\/a|not specified|unassigned|(unknown|unnamed|unidentified)\b.*|(the )?speaker\b.*)$/i;

/** Drop repeats across windows and keep an even spread of the rest. */
function distinct<T>(items: T[], name: (item: T) => string, max: number): T[] {
  const seen = new Set<string>();
  const kept = items.filter((item) => {
    const key = name(item).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return pickEvenly(kept, max);
}

export async function writeReport(
  input: ReportInput,
  deps: { fetchImpl?: typeof fetch } = {}
): Promise<WrittenReport> {
  const guide = KIND_GUIDE[input.kind];
  const system =
    `You are a candid, specific communication coach. The host of a ${guide.label} held over PairUX (a screen-sharing and call app) wants to do better next time. ` +
    'Write to the host as "you". Be direct and concrete. Use only what is in the text you are given; never invent anything. Do not flatter.';
  const context = contextText(input);
  let model = '';
  const ask = async <T>(user: string, schema: z.ZodType<T>, shape: string): Promise<T> => {
    try {
      const answer = await c0mputeJson({
        system,
        user,
        schema,
        shape,
        maxTokens: 2000,
        timeoutMs: 120_000,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
      model = answer.model;
      return answer.value;
    } catch (error) {
      if (error instanceof C0mputeError) throw new ReportUnavailableError(error.message);
      throw error;
    }
  };

  const windows = transcriptWindows(input.segments);
  const parts: z.infer<typeof windowSchema>[] = [];
  for (const [index, window] of windows.entries()) {
    parts.push(
      await ask(
        `${context}\n\nTranscript, part ${String(index + 1)} of ${String(windows.length)}:\n${transcriptText(window)}\n\n` +
          'About this part only: summarise it in two sentences; give up to 2 things the host did well and up to 2 to improve (each with a concrete suggestion of what to do or say instead), citing what was said; up to 2 moments worth replaying; and every task someone committed to. ' +
          'Copy each "at" from the [time] of the line it is about. Use empty lists when there is nothing.',
        windowSchema,
        '{"summary":"...","strengths":[{"title":"...","detail":"...","at":"0:00"}],"improvements":[{"title":"...","detail":"...","suggestion":"...","at":"0:00"}],"keyMoments":[{"at":"0:00","label":"..."}],"actionItems":[{"task":"...","owner":"name or null"}]}'
      )
    );
  }

  const notes = parts
    .map((part, index) =>
      [
        `Part ${String(index + 1)}: ${part.summary}`,
        ...part.strengths.map((one) => `+ [${one.at}] ${one.title}: ${one.detail}`),
        ...part.improvements.map((one) => `- [${one.at}] ${one.title}: ${one.detail}`),
        ...part.actionItems.map((one) => `Task agreed: ${one.task}`),
      ].join('\n')
    )
    .join('\n\n');
  const measured = `${context}\n\nMeasured from the transcript (accurate, use as evidence):\n${metricsText(input.metrics)}`;
  const basis = `${measured}\n\nNotes on the call:\n${notes}`;

  const overall = await ask(
    `${basis}\n\nGive the call a headline (under 12 words), a score from 1 to 10 where 5 is an ordinary ${guide.label} and 8 or more is genuinely strong, a summary of three or four sentences, and the top three things to practice before the next ${guide.label}, one sentence each.`,
    overallSchema,
    '{"headline":"...","score":5,"summary":"...","practiceNext":["...","...","..."]}'
  );
  const delivery = await ask(
    `${basis}\n\nComment on the delivery, one or two sentences each: pace, clarity, confidence, filler words, and listening.`,
    deliverySchema,
    '{"pace":"...","clarity":"...","confidence":"...","fillerWords":"...","listening":"..."}'
  );
  const focus = await ask(
    `${basis}\n\n${guide.focus} Give two to five points. Copy each "at" from the [time] in the notes, or use "".`,
    focusSchema,
    '{"points":[{"title":"...","detail":"...","at":"0:00"}]}'
  );

  const timed = ({ title, detail, at }: z.infer<typeof point>) => ({
    title,
    detail,
    atMs: checkedTime(at, input.segments),
  });
  return {
    model,
    report: {
      headline: overall.headline,
      overallScore: Math.round(overall.score),
      summary: overall.summary,
      speakers: [],
      strengths: distinct(
        parts.flatMap((part) => part.strengths),
        (one) => one.title,
        5
      ).map(timed),
      improvements: distinct(
        parts.flatMap((part) => part.improvements),
        (one) => one.title,
        5
      ).map((one) => ({ ...timed(one), suggestion: one.suggestion })),
      delivery,
      visuals: null,
      focus: { title: guide.title, points: focus.points.slice(0, 5).map(timed) },
      keyMoments: distinct(
        parts.flatMap((part) => part.keyMoments),
        (one) => one.label,
        8
      ).flatMap(({ at, label }) => {
        const atMs = checkedTime(at, input.segments);
        return atMs === null ? [] : [{ atMs, label }];
      }),
      actionItems: distinct(
        parts.flatMap((part) => part.actionItems),
        (one) => one.task,
        20
      ).map(({ task, owner }) => ({ task, owner: owner && !NOBODY.test(owner) ? owner : null })),
      practiceNext: overall.practiceNext.slice(0, 3),
    },
  };
}

/** Evenly spaced pick of at most `max` items, always keeping the first and last. */
export function pickEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const picked: T[] = [];
  for (let i = 0; i < max; i++) {
    const item = items[Math.round((i * (items.length - 1)) / (max - 1))];
    if (item !== undefined) picked.push(item);
  }
  return picked;
}
