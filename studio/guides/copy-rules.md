# Copy rules (titles, posts, voiceover)

- No em dashes or en dashes anywhere. Use a period, a comma, or "and".
- Humor is welcome, but every line also carries a search keyword (for OpenLIT: AI agent ROI,
  AI agent cost tracking, AI agent tracing, OpenTelemetry, prompt management).
- Lead with the pain, not the product. The product name arrives after the hook.
- Short sentences. One idea per sentence. Read it aloud: if you run out of breath, split it.
- End with an open question that invites comments ("What does your agent lie about?").
- Links go at the END of LinkedIn posts. On Slack, put extra links in the thread reply, not the main post.
- LinkedIn video posts: upload to YouTube first, then post on LinkedIn with the YouTube link as a preview
  card (`post_linkedin` with `linkUrl`). Link cards only form when the post is created, editing does not add one.
- Before a title, post, article, script, or voiceover line is shown or published, run the humanizer pass on it
  (`guides/human-writing.md`, full method in `vendor/humanizer/SKILL.md`, tool `get_writing_guide`). It removes
  AI writing tells and must not change a fact.
- Never claim features the product does not have. Pull feature names from the docs or the PR.
