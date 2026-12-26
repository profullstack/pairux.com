# Handoff: product AI on c0mpute only

Rules: /home/anthony/.claude/jobs/65950c5a/tmp/AI-BRIEF.md (read first; one app at a time, finish each before the next).
Do not commit this file to the default branch: `git rm HANDOFF.md` before opening the PR.

## Done

- Worktree `/home/anthony/.claude/jobs/65950c5a/tmp/ai-pairux`, branch `feat/ai-c0mpute-only`. No code changed yet.
- Read `~/src/profullstack/ai-providers`: text only (no images), and it falls back to OpenAI/Anthropic unless `AI_PAID_FALLBACK=off`.

## Blockers

- None. The 7-day usage limit was at 95% (resets 2026-12-27 21:00 UTC).

## Next steps

1. pairux.com (profullstack/pairux.com): replace paid calls in apps/web/src/lib/copilot/{llm,voice}.ts, lib/translation/translator.ts, lib/call-analysis/{report,transcribe}.ts, app/api/live/generate-banner/route.ts, packages/ai-core/src/providers/anthropic.ts.
2. mynaposter.com (profullstack/mynaposter): packages/core/src/ai/{anthropic,openai}.ts. Check the hosted API and web default provider; keep users' own keys.
3. moshcoding.com (moshcoder/moshcoding): lib/genart.ts (images).
4. bittorrented.com (profullstack/media-streamer): src/lib/translate/gemini.ts, src/app/api/news/summarize/route.ts, src/lib/finance/analysis/pipeline.ts.
   For each: test, typecheck, one real c0mpute call, PR, squash-merge when green, verify live, report.
