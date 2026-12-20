# Cost and Limits Reference

Pricing estimates and free-tier limits, moved from SKILL.md.

## Cost and Limits Reference

The Claude API is billed per token; there is no free tier. New API accounts get free credits. Prices for `claude-haiku-5-5` (prompts up to 100K tokens), in USD per million tokens: input 0.10, 5-minute cache write 0.125, 1-hour cache write 0.20, cache hit 0.01, output 0.50. The Message Batches API halves every price.

**Estimate per 1,000 items** (5 items per request = 200 requests; ~1,500-token system prompt, ~200 input tokens per item, ~600 output tokens per request including thinking at low effort):

| Mode | Input (USD) | Output (USD) | Total per 1,000 items (USD) |
|---|---|---|---|
| Real-time, no caching | 0.05 | 0.06 | ≈ 0.11 |
| Real-time, system prompt cached | 0.023 | 0.06 | ≈ 0.08 |
| Message Batches (50% off) | 0.01–0.03 | 0.03 | ≈ 0.04–0.06 |

Output dominates, so longer summaries or more thinking raise the cost most. Structured outputs add a small injected system prompt to each request. Measure with `usage` on a real run before scaling up.

| Service | Free Limit | Typical Usage |
|---|---|---|
| Claude API | No free tier; rate limits depend on your usage tier (429 when exceeded) | ~56 req/day at 3-hr intervals ≈ a few cents a day |
| GitHub Actions | Unlimited (public repos) | ~20 min/day |
| Notion API | Unlimited | ~200 writes/day |
| Supabase | 500MB DB, 2GB transfer | Fine for most agents |
| Google Sheets API | 300 req/min | Works for small agents |
