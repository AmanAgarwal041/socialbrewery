# Human writing (articles, posts, scripts, voiceover, email)

Anything a person will read or hear goes through the humanizer pass before it is shown, saved, or
published: blog articles, LinkedIn and X posts, Reddit posts and comments, video scripts and
voiceover lines, titles, descriptions, and email drafts. The full method is the vendored skill at
`vendor/humanizer/SKILL.md` (MIT, by Siqi Chen, built on Wikipedia's "Signs of AI writing"). Tools
return it as `get_writing_guide`. Use it in its embedded mode: hand back only the final text.

How to apply it:

1. Write the draft.
2. Mark the tells, strongest first, then rewrite. State each point directly.
3. Check that no fact, name, number, date, quote, or link changed or went missing.
4. Hand over only the final text.

The tells that matter most here:

- Contrast that adds only weight: "not X but Y", "it's not X, it's Y", "X rather than Y".
- One-line closers that repeat the point, rows of fragments, "Let that sink in."
- Sayings dressed as depth: "the real question is", "at its core", "X is the Y of Z".
- Run-ups before the point: "Let's dive in", "Here's the thing", "Honestly?", "the hard part is".
- Arguing with an objection nobody made: "To be clear", "This isn't about", "You might think".
- Ideas forced into threes, and several sentences in a row that open the same way.
- Em dashes and en dashes. Never use them. Use a period, a comma, a colon, or parentheses.
- Stock AI words: delve, crucial, pivotal, robust, showcase, landscape, testament, underscore, vibrant, seamless.
- Inflated significance and sales language: "marks a pivotal moment", "groundbreaking", "stunning".
- Unnamed authority: "experts say", "industry reports". Name the source and what it said, or cut it.
- "Serves as", "stands as", "boasts" where "is" or "has" would do.
- Bold labels on every list item, title case headings, emoji as bullets.
- Chat leftovers: "Great question!", "I hope this helps", "Let me know if".

What it must not do:

- It never adds a fact, a number, a customer, or a feature. Where a draft is generic and no true
  detail is at hand, write a simpler sentence.
- It keeps the writer's voice. If the person gave a writing sample, match the sample first.
- Spoken lines stay speakable: short sentences still win in voiceover.
- Informal text that is already human (a short reply, a comment) is left alone.
