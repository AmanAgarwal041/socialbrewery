# Retro pop
> Flat color blocks that change every scene, chunky sign lettering with a hard shadow and one hollow word, letters that bounce in, and small moving shapes.

Good for news updates, launch teasers, number-led stories, and anything that should feel loud, friendly, and hand-made rather than corporate.

- Turn it on with style `retro-pop` on the project (`create_video_project`) or on `make_motion_video`. It changes the whole look, so every scene follows it; scene effects other than `counter` and `endcard` are not needed.
- Colors come from the style, not the brand: cream, forest green, mustard, plum, tomato, and teal blocks in turn, each with its own type color and shadow color. The end card is near-black with the brand mark, button, and question.
- Headlines are set in Bungee (SIL OFL 1.1), always capitals. Keep them to one to three short words; a word longer than nine letters is set smaller to fit. With two or more words the last word is drawn hollow (outline only). `highlight` fills one word with the shadow color instead.
- Letters drop in and bounce, then a small wave runs through them while the scene holds. Give each scene at least 3 s so the bounce can settle.
- Scene shape: `kicker` is a short label on a tilted tag (it also runs in the ticker band with the brand name), `headline` is the big line, `sub` is one or two plain sentences.
- Fillers are automatic: a numbered starburst, a halftone patch, a bouncing dot, ring, and plus, and the ticker band. Do not describe or add your own.
- Numbers: a scene with `stat` and effect `counter` counts up over turning sun rays, and the number squashes when it lands. Put the unit in `stat.suffix` (it is set small under the number). One or two per video, real numbers only.
- Screenshots still work (`image`), framed with a hard shadow. Use at most one or two.
- Finish with `endcard`.
- This is a general retro poster look. Do not rebuild a specific brand's or designer's artwork in it.
