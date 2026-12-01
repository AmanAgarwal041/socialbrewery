# Rive graphics
> Vector characters, icons, charts, and diagrams built as a Rive file by the agent, then placed in a scene as stills or a frame sequence.

Good for a mascot, an animated diagram, a custom chart, or an icon set that the bundled effects cannot draw.
Read `vendor/rive/SKILL.md` first. It decides when Rive fits; this page is how it plugs into Video Studio.

## Rules

- Ask the user before installing the Rive CLI. If they say no, use the bundled effects and do not ask again.
- The CLI runs on the user's computer or a Node server (macOS on Apple Silicon, Linux x86_64, Windows). It is not available on Cloudflare Workers or inside the Chrome extension.
- Creating, previewing, verifying, and screenshots need no account. `--publish` (a signed `.riv`) needs `rive login`, and free plans add a Rive splash screen to published files. Screenshots are enough for video.
- The CLI sends usage analytics by default. Tell the user, and offer `rive analytics off` or `DO_NOT_TRACK=1`.
- Rive graphics are illustrations. Label them `STYLIZED` when they sit near real product screenshots, and never draw a fake product UI or a made-up chart. Numbers in a Rive chart must be real, same as `counter` and `pillars`.
- Do not trust flags from memory. Run `rive docs` and `rive schema <Type>`; the CLI changes faster than this page.

## Flow

1. Install (after the user agrees): `brew install --cask rive-app/tap/rive-cli`, or `curl -fsSL https://releases.rive.app/cli/install.sh | sh`. Check with `rive doctor`.
2. `rive create <name>` writes `rive.yaml`, `scene.rml` (Rive Markup Language, plain text), and `AGENTS.md`. Read that `AGENTS.md` and follow it.
3. Edit `scene.rml`. Use the brand kit colors and keep the artboard at the size you need in the scene (for a full-width graphic: 1920x1080 for `16x9`, 1080x1920 for `9x16`).
4. `rive <name> --verify` must pass (exit 1 on errors). `rive inspect --summary` shows what is in the file.
5. Render, headless and deterministic:
   - One still: `rive <name> --screenshot=out.png --advance=1.5s --viewport=1920x1080`. Without `--advance` you get the rest pose, so start at `--advance=1`. A bare number is frames at 60 fps.
   - A frame sequence: one screenshot per frame, with `--advance=2` per output frame for 30 fps (`--advance=0`, `2`, `4`, ...). Use `--seed=<N>` so every frame of a randomized scene agrees.
   - `--artboard=<name>`, `--fit=<mode>`, and `--data=path=value` pick the artboard and drive data-bound values before the capture.
6. Use the result:
   - Stills: `add_studio_asset { name, base64 }`, then `image: "assets/<name>"` on a scene. Effects like `focus`, `rack`, and `pop` animate the still, which is often enough.
   - Moving graphic: encode the sequence with ffmpeg (`ffmpeg -framerate 30 -i f_%04d.png -c:v libx264 -pix_fmt yuv420p clip.mp4`) and cut it in next to the rendered composition. Scenes take images, not video, so a Rive clip is its own shot.
7. Look at the frames before the long render, the same way as the contact sheet.

## What not to do

- Do not load the Rive web runtime inside the composition template. The template must stay seekable from `window.__timelines.main` with no real-time loop, and the runtime's own render loop breaks that.
- Do not ship or post the `.riv` on the user's behalf. `rive push`, `pull`, and `--publish` touch their Rive account; `pull` overwrites local files.
