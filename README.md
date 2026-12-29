# uc.do — 《星落之井》 A Sky Beneath

> *Look down, and find another sky beneath.*

A pure atmospheric anime-cinema single-page portal built for **`uc.do`** and zero-config static deployment on **Cloudflare Pages**.

## Experience ("95% Still, 5% Story")

- **Bespoke Dual-Aspect Paintings**: Dedicated 16:9 desktop (`public/art/sky-beneath-desktop.jpg`) and 9:16 mobile (`public/art/sky-beneath-mobile.jpg`) shrine twilight & starry puddle plates, plus a painted sunlit summer sky plate (`public/art/day-sky.jpg`).
- **Daytime-Sky Ripples**: Click or tap the starry puddle (or press `Space`) to send perspective ripples across the water—wherever the ripple waveband travels, the night Milky Way briefly parts to reveal a sunlit daytime sky reflection.
- **Water-Only Shooting Stars**: Quiet shooting stars occasionally streak exclusively across the reflected sky beneath your feet while the real dusk above stays still.
- **Floating Golden Maple Leaf**: A single autumn maple leaf bridges both worlds, gently drifting and nudged physically by passing ripples.
- **Optional Synthesized Ambience**: Click the quiet corner audio toggle for synthesized post-rain mountain night breeze and pentatonic water droplet notes (zero audio files).

## Personalize (Optional)

Edit `src/site.config.ts` if you ever want to add a quiet subtitle or 2–3 minimal links in the bottom-right corner. By default, only moonlight `uc.do` appears.

## Local Development & Deploy to Cloudflare Pages

Requires Node.js 20+:

```bash
npm install
npm run dev
```

Deploy to Cloudflare Pages:
- **Git Auto-Deploy**: Connect this folder to Cloudflare Pages with build command `npm run build` and output directory `dist`, then bind `uc.do`.
- **CLI Deploy**:
  ```bash
  npx wrangler login
  npm run cf:deploy
  ```
