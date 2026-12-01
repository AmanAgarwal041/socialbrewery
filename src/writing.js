// The writing guide every assistant applies to prose before it is shown or published: our short house
// rules (studio/guides/human-writing.md) and the vendored humanizer skill (studio/vendor/humanizer, MIT).
// Pure: it only reads the bundled pack, so it runs on Node and on Workers.
import { STUDIO_FILES } from './studio-pack.js';

export const WRITING_TOOL = {
  name: 'get_writing_guide',
  description: 'The humanizer writing guide: how to find and remove AI writing tells (not-X-but-Y contrasts, one-line closers, staged openers, forced triads, dashes, inflated claims, stock AI words, bold labels, chat leftovers) without changing a fact. Read it once, then run its process on every article, post, script, voiceover line, or email before you show, save, or publish it.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
};

/** One line for system prompts: when to read the guide and what it must not change. */
export const WRITING_RULE = 'Before you show, save, or publish prose you wrote (an article, a post longer than two sentences, a video script or voiceover, an email), call get_writing_guide once in the conversation and run its process on the draft in embedded mode: return only the final text. Never use em dashes or en dashes. The pass must not add, drop, or change a fact, name, number, date, quote, or link.';

/** The short rules, for prompts that cannot call tools (email drafts). */
export const WRITING_DIGEST = `Write like one person writing to another, and remove AI writing tells before you answer:
- State the point directly. No "not X but Y" or "it's not X, it's Y" contrasts, no one-line closers that repeat the point, no rows of fragments.
- No run-ups ("Let's dive in", "Here's the thing", "Honestly?"), no sayings dressed as depth ("at its core", "the real question is"), no answering objections nobody raised.
- Do not force ideas into threes. Vary how sentences open and how long they are.
- No em dashes or en dashes. Use a period, a comma, a colon, or parentheses.
- Avoid stock AI words (delve, crucial, pivotal, robust, showcase, landscape, testament, seamless, vibrant) and sales language (groundbreaking, stunning, game-changing). Use "is" and "has", not "serves as" or "boasts".
- No unnamed authority ("experts say"), no inflated significance, no bold labels, no chat leftovers ("I hope this helps").`;

/** The full guide as one Markdown document: house rules first, then the vendored skill without its frontmatter. */
export function writingGuide() {
  const house = STUDIO_FILES['guides/human-writing.md'] || '';
  const skill = String(STUDIO_FILES['vendor/humanizer/SKILL.md'] || '').replace(/^---\n[\s\S]*?\n---\n+/, '');
  return `${house.trim()}\n\n---\n\n${skill.trim()}\n`;
}
