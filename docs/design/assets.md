# Quarters assets: what's found and what needs generating

Written 2026-12-14. The visual rules are in [DESIGN.md](../../DESIGN.md) §6.

## Found (free, no generation needed)

| Need | Source | Licence | Notes |
| --- | --- | --- | --- |
| Feature icons in 3D (coin, key, safe, camera, calendar, clock, wallet, lock, tick, file) | [3dicons](https://3dicons.co) ([repo](https://github.com/realvjy/3dicons)) | CC0 | Take the **clay** renders and tint them lime with a small script (tested: coin, key, safe and camera read well). There are 120 subjects, so check the repo's `content/3dicons-meta/` for names |
| UI icons | [Lucide](https://lucide.dev) (`lucide-react`, and the taste kit's `ui:` set) | ISC | One line set everywhere, homepage and app |
| Wallet, chain and explorer logos | MetaMask, Ethereum and Etherscan brand kits | Their brand terms | Real logos in their own colours. Never redraw them |
| Display and UI font | [Geist and Geist Mono](https://vercel.com/font) | SIL OFL | Self-host under `app/public/fonts` |
| Line-art people, if needed later | [Open Peeps](https://www.openpeeps.com), [Open Doodles](https://www.opendoodles.com) | CC0 | Fallback only. Their style is looser than the reference's |

The logo is drawn as SVG (`docs/design/brand/`), so it uses no image generations.

## To generate: 4 Gemini images in total (the 4th is at the end)

### How to get the most out of each generation

On a basic plan, Nano Banana Pro gives only a few images a day, after which Gemini quietly falls back to the standard model.

1. **Several assets per image.** Generation 2 asks for six illustrations in one 3×2 sheet, and I cut them apart. One image costs the same as one generation, and the six come out in a single matching style.
2. **One complete prompt and no follow-up chatting.** Every edit ("make the hand bigger") costs another generation. Send each prompt below as it is, in a new chat.
3. **Use Pro first.** Run generation 1 when the limit has just reset. Check that the result says it used Nano Banana Pro (the "Thinking" / Pro image model). If it fell back to the standard model, save the result anyway; I'll judge whether it's usable.
4. **Let the first image set the style.** For generations 2 and 3, upload your generation 1 result as the style reference. That keeps all three consistent without using a generation on style tests. Don't upload the Dribbble shot: it's another designer's artwork.
5. **Make cutting easy:**
   - Pure white backgrounds and black outlines everywhere, so I can remove the background by flood fill.
   - Wide gutters between tiles.
   - Nothing in the bottom-right corner, where Gemini puts its visible sparkle watermark.
6. **No text in the images.** Text renders imperfectly, and every word on the page is live HTML anyway.
7. **If one tile in a sheet is bad,** don't regenerate the sheet. Tell me which one; I may be able to fix it in code, or we redo only that tile in the next window.
8. **Download each image at full size** (the download button, not a screenshot) into `docs/design/generated/` as `gen1-hero.png`, `gen2-lifecycle.png` and `gen3-empty.png`.

### Generation 1: hero plate (portrait 4:5)

> A clean editorial illustration on a pure white background, portrait 4:5, high resolution. Two human hands drawn in confident black ink line art (about 2 px lines, round line ends, white fill, no shading) reach toward each other from the upper left and the lower right. The upper hand gives a simple house key to the lower hand. Between and below them sit three short stacks of glossy 3D coins in lime green (#74AE2E body, pale yellow-green highlights, deep olive shadows), with one coin cut cleanly into four equal quarter wedges and one quarter wedge lifting slightly away from the others. A few small hand-drawn accents float around: two outlined diamond sparkles and two outlined plus signs, black line only. The mix of flat black line drawing and shiny 3D lime coins is deliberate. Composition centered with generous white margin on all sides, nothing touching the edges, and the bottom-right corner left completely empty. No text, no letters, no numbers, no background shapes, no shadows on the white ground.

### Generation 2: lifecycle sheet, six spot illustrations (landscape 16:9)

Upload `gen1-hero.png` first, then send:

> Using exactly the same style as the uploaded image (black ink line art with white fill plus glossy lime-green 3D coins), make one landscape 16:9 sheet on a pure white background with six separate small illustrations arranged in a 3 by 2 grid, each centered in its own cell with wide empty white gutters between cells and no borders or boxes. Leave the bottom-right corner of the sheet empty. No text anywhere.
> Top row, left to right: (1) three different hands each dropping one lime coin into a single shared glass jar; (2) one hand passing a house key to another hand while a lime coin moves the other way between them; (3) a line-drawn camera photographing a corner of a room with a small scuff mark on the wall, framed by a dotted rectangle.
> Bottom row, left to right: (4) an open apartment door with a taped cardboard moving box in front of it and a wall calendar beside it; (5) a balance scale holding a small stack of lime coins on one pan and a folded paper on the other, the pans level; (6) a short stack of lime coins split into four quarter wedges, with one wedge sliding toward an open hand.
> Keep every illustration the same scale and line weight, each object fully inside its cell.

### Generation 3: empty states and 404 (landscape 16:9)

Upload `gen1-hero.png` first, then send:

> Using exactly the same style as the uploaded image (black ink line art with white fill, occasional glossy lime-green 3D accents), make one landscape 16:9 sheet on a pure white background with four separate small illustrations in a single row, evenly spaced, wide white gutters, no borders. Leave the bottom-right corner empty. No text.
> Left to right: (1) an empty four-pane window frame with a small potted plant on the sill; (2) a camera beside an empty dotted photo frame; (3) an empty balance scale with level pans and one lime coin resting at its base; (4) a single house key on a ring lying alone on a doormat.

## What each generated asset becomes

| File | Slices into | Used in |
| --- | --- | --- |
| `gen1-hero.png` | `hero.webp`, cut out and placed inside the arch panel | Homepage first screen, with the live lease card over it |
| `gen2-lifecycle.png` | `step-fund`, `step-pass-on`, `step-check`, `step-move-out`, `step-dispute`, `step-refund` | Homepage lifecycle; lease page timeline tooltips |
| `gen3-empty.png` | `empty-leases`, `empty-photos`, `empty-disputes`, `not-found` | App empty states and the 404 page |

Until the images arrive, the pages use lime-tinted 3dicons in these slots. Nothing ships blank.

**Done 2026-12-16 for generations 1 to 3.** `scripts/design/cut-illustrations.py` cuts the three downloads in `docs/design/` into transparent WebPs: `img/hero-art.webp`, `img/steps/{fund,pass-on,move-out,dispute}.webp` and `img/empty/{leases,not-found,photos,disputes}.webp`. The empty drawings appear on "no lease names this wallet" (leases), a bad link or unknown fingerprint (not-found), the landlord's move-in photos step before any are recorded (photos) and the mediator's "no disputes" card (disputes). Generation 2 came back with five tiles, not six: the quarter-wedge tile is missing, and the camera-at-a-wall tile has no slot yet, so it isn't exported. The 404 page doesn't exist yet.

### Generation 4: move-in and move-out photos of one wall (landscape, for the mediator screen)

Replaces `app/public/img/evidence/wall-move-in.webp` and `wall-move-out.webp`, which are drawn placeholders. Save the download as `docs/design/generated/gen4-evidence.png`.

> A realistic smartphone photo pair of the same bedroom wall, side by side as two separate frames on a pure white background with a gap between them, each frame 4:3. Same camera position and framing in both. The wall is warm off-white painted plaster with a white baseboard, an oak floor strip at the bottom, a single wall outlet low on the left, and the corner of a dark wooden desk at the right. Soft daylight from a window on the left. Left frame: the wall is clean except for one faint small scuff in the middle. Right frame: identical, plus a fresh gouge about 6 cm long through the paint just above the desk, with small chips of paint around it. Natural, slightly imperfect phone-photo look, no people, no text, no watermark, nothing in the bottom-right corner.
