'use strict';
// Realistic demo replies for screenshots (FAKE_RICH=1).
module.exports = function rich(side, prompt, fallback) {
  if (/disagree on anything that matters/.test(prompt)) {
    return '```json\n{"agreement": 62, "disputes": [{"point": "How many months to require", "a": "Only months elapsed so far", "b": "Always 12"}, {"point": "Counting orders vs months", "a": "COUNT(DISTINCT month)", "b": "COUNT(*)"}]}\n```';
  }
  if (/KEEP or CONCEDE/.test(prompt)) {
    return side === 'claude'
      ? '1. KEEP: Requiring 12 means nobody qualifies until December; the requirement must track months elapsed.\n2. KEEP: COUNT(*) counts orders, so two orders in March would wrongly fill in for a missing April.'
      : '1. CONCEDE: Fair, 12 only works for a full past year.\n2. CONCEDE: DISTINCT months is correct; COUNT(*) over-counts.';
  }
  if (/Answer A:/.test(prompt)) {
    return `Use a **window function over a month calendar**, not a \`GROUP BY\` with \`HAVING COUNT(*) = 12\` alone — that version silently passes customers with two orders in one month and none in another.

\`\`\`sql
WITH months AS (
  SELECT generate_series(date_trunc('year', now()), date_trunc('month', now()), interval '1 month') AS m
),
active AS (
  SELECT DISTINCT customer_id, date_trunc('month', ordered_at) AS m
  FROM orders
  WHERE ordered_at >= date_trunc('year', now())
)
SELECT a.customer_id
FROM active a
GROUP BY a.customer_id
HAVING COUNT(DISTINCT a.m) = (SELECT COUNT(*) FROM months);
\`\`\`

**Edge cases to watch**
- The current month is still running, so compare against months *so far*, not 12.
- Use the customer's time zone if orders near midnight matter.
- Cancelled orders should be filtered out before counting.

\`\`\`json
{"agreement": 78, "confidence": "high", "agreed": ["Count distinct months", "Filter to this year", "Exclude cancelled orders"], "disagreements": [{"point": "How many months to require", "a": "Always 12", "b": "Only months elapsed so far", "resolution": "Months so far — otherwise nobody qualifies until December"}, {"point": "Time zones", "a": "Ignore", "b": "Convert to customer time zone", "resolution": "Mentioned as an edge case; UTC is fine for most reports"}]}
\`\`\``;
  }
  if (/Another expert's answer/.test(prompt)) {
    return side === 'claude'
      ? `VERDICT: DISAGREE

## Critique
- It requires 12 months, so in December's absence nobody qualifies — the count should be months elapsed so far.
- It does not exclude cancelled orders.

## Improved answer
Count distinct order months per customer this year and compare against the number of months elapsed so far, after removing cancelled orders.`
      : `VERDICT: DISAGREE

## Critique
- \`COUNT(*) = 12\` counts orders, not months; two orders in one month would pass.
- Missing the time zone caveat for orders near midnight.

## Improved answer
Use \`COUNT(DISTINCT date_trunc('month', ordered_at))\` and compare with the months so far this year.`;
  }
  if (/write an implementation plan/.test(prompt)) {
    return `## Goal
A command-line tool that renames photos in a folder to \`YYYY-MM-DD_HHMMSS.jpg\` using the date the photo was taken.

## Approach
- Python 3.11, \`Pillow\` for EXIF, standard library for everything else.
- Dry run by default; \`--apply\` actually renames.
- Never overwrite: add \`-1\`, \`-2\` suffixes on clashes.

## Steps
1. Create \`photo_renamer/cli.py\` with argument parsing (\`folder\`, \`--apply\`, \`--recursive\`).
2. Create \`photo_renamer/dates.py\` to read \`DateTimeOriginal\`, falling back to file modified time.
3. Create \`photo_renamer/plan.py\` that builds the rename plan and resolves name clashes.
4. Add \`tests/test_plan.py\` covering clashes, missing EXIF and non-image files.
5. Add \`pyproject.toml\` with a \`photo-rename\` entry point.

## Risks and edge cases
- Photos with no EXIF date.
- Two photos taken in the same second.
- Read-only files on Windows.

## How to test it
Run \`python -m pytest -q\`, then \`photo-rename ./samples\` for a dry run.`;
  }
  if (/builder's plan/.test(prompt)) return 'VERDICT: CHANGES\n1. Handle `.heic` files or skip them with a clear message — they are common from phones.\n2. Log every rename to `rename-log.csv` so the user can undo by hand.';
  if (/All changes since the task started/.test(prompt)) return 'VERDICT: APPROVE\n1. low: `dates.py` — consider caching EXIF reads for very large folders.';
  if (/Implement it now/.test(prompt)) return 'Built the tool: `photo_renamer/cli.py`, `dates.py`, `plan.py`, tests in `tests/test_plan.py`. Run `photo-rename <folder>` for a dry run and add `--apply` to rename.';
  if (/^(?![\s\S]*(VERDICT|Round|wants more))/.test(prompt) && /SQL/i.test(prompt)) {
    return side === 'claude'
      ? `Group orders by customer and month, then keep customers whose number of **distinct** active months equals the months elapsed this year.

\`\`\`sql
SELECT customer_id
FROM orders
WHERE ordered_at >= date_trunc('year', now())
GROUP BY customer_id
HAVING COUNT(DISTINCT date_trunc('month', ordered_at)) =
       EXTRACT(MONTH FROM now());
\`\`\`

This avoids counting two orders in the same month twice.`
      : `You can group by customer and require 12 months:

\`\`\`sql
SELECT customer_id
FROM orders
WHERE EXTRACT(YEAR FROM ordered_at) = EXTRACT(YEAR FROM now())
  AND status <> 'cancelled'
GROUP BY customer_id
HAVING COUNT(*) = 12;
\`\`\`

Remember to exclude cancelled orders.`;
  }
  return fallback;
};
