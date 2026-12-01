// The writing guide the agent applies to prose before it is shown or published: the house rules
// (studio/guides/human-writing.md) and the vendored humanizer skill (studio/vendor/humanizer, MIT,
// Copyright (c) 2025 Siqi Chen; notice in THIRD_PARTY_NOTICES.txt). The same documents the connector serves.
import house from '../../../studio/guides/human-writing.md?raw'
import skill from '../../../studio/vendor/humanizer/SKILL.md?raw'

export function writingGuide() {
  return `${house.trim()}\n\n---\n\n${skill.replace(/^---\n[\s\S]*?\n---\n+/, '').trim()}\n`
}
