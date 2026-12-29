import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import { waterAmbience } from '../audio/waterAmbience';
import { SITE_CONFIG } from '../site.config';

export interface SkyBeneathHandle {
  dropRippleAtCenter: () => void;
}

interface Ripple {
  x: number;
  y: number;
  bornAt: number;
  duration: number;
  maxRadius: number;
  prevRadius: number;
  phase: number;
  isEcho: boolean;
  nudgedLeaf: boolean;
  hitStarDot: boolean;
}

interface WakePoint {
  x: number;
  y: number;
  bornAt: number;
  duration: number;
  radius: number;
  phase: number;
  intensity: number;
}

interface WaterSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  bornAt: number;
  duration: number;
  size: number;
  warm: boolean;
}

interface ShootingStar {
  startU: number;
  startV: number;
  endU: number;
  endV: number;
  bornAt: number;
  duration: number;
}

interface CoverRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface WordmarkPlate {
  canvas: HTMLCanvasElement;
  cssWidth: number;
  cssHeight: number;
  dotRatioX: number;
  dotRatioY: number;
  scale: number;
}

// Calibrated shoreline UV polygons matching the wet stone curb of both generated plates
const DESKTOP_SHORE_UV: readonly [number, number][] = [
  [0.0, 0.515],
  [0.15, 0.482],
  [0.34, 0.468],
  [0.54, 0.474],
  [0.74, 0.482],
  [0.88, 0.495],
  [1.0, 0.51],
];

const MOBILE_SHORE_UV: readonly [number, number][] = [
  [0.0, 0.496],
  [0.22, 0.474],
  [0.48, 0.465],
  [0.76, 0.475],
  [1.0, 0.492],
];

const MAX_ACTIVE_RIPPLES = 9;
const MAX_WAKE_POINTS = 30;
const MAX_WATER_SPARKS = 24;
const ELLIPSE_Y_RATIO = 0.34;
const MAX_MAIN_PIXELS = 3_686_400; // ~2560x1440 RGBA pixel budget cap
const MAX_REVEAL_PIXELS = 1_440_000;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function computeCoverRect(
  viewW: number,
  viewH: number,
  natW: number,
  natH: number
): CoverRect {
  if (natW <= 0 || natH <= 0) {
    return { x: 0, y: 0, w: viewW, h: viewH };
  }
  const scale = Math.max(viewW / natW, viewH / natH);
  const w = natW * scale;
  const h = natH * scale;
  return {
    x: (viewW - w) * 0.5,
    y: (viewH - h) * 0.5,
    w,
    h,
  };
}

function getShorelinePoints(
  rect: CoverRect,
  isMobilePlate: boolean
): Array<{ x: number; y: number }> {
  const src = isMobilePlate ? MOBILE_SHORE_UV : DESKTOP_SHORE_UV;
  return src.map(([u, v]) => ({
    x: rect.x + u * rect.w,
    y: rect.y + v * rect.h,
  }));
}

function shorelineYAtX(points: Array<{ x: number; y: number }>, x: number): number {
  if (points.length === 0) return 0;
  if (x <= points[0].x) return points[0].y;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (x >= a.x && x <= b.x) {
      const span = b.x - a.x;
      const t = span > 0 ? (x - a.x) / span : 0;
      return a.y + (b.y - a.y) * t;
    }
  }
  return points[points.length - 1].y;
}

function clipPuddleRegion(
  ctx: CanvasRenderingContext2D,
  shore: Array<{ x: number; y: number }>,
  viewW: number,
  viewH: number
): void {
  if (shore.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(Math.min(0, shore[0].x), shore[0].y);
  for (let i = 0; i < shore.length; i += 1) {
    ctx.lineTo(shore[i].x, shore[i].y);
  }
  const last = shore[shore.length - 1];
  ctx.lineTo(Math.max(viewW, last.x), last.y);
  ctx.lineTo(Math.max(viewW, last.x), viewH + 4);
  ctx.lineTo(Math.min(0, shore[0].x), viewH + 4);
  ctx.closePath();
  ctx.clip();
}

/**
 * Pre-renders the moonlight silver-blue wordmark ("uc   do") onto an offscreen canvas
 * in Cormorant Garamond with soft starlight edges. The golden amber star-dot is drawn
 * separately so it can bloom and emit a quiet echo ripple when touched by passing waves.
 */
function buildWordmarkPlate(targetWidthCss: number, maxCanvasWidthCss: number): WordmarkPlate {
  const scale = 2;
  const off = document.createElement('canvas');
  const oCtx = off.getContext('2d');

  const leftText = SITE_CONFIG.domainLeft;
  const rightText = SITE_CONFIG.domainRight;
  const subtitle = SITE_CONFIG.subtitle.trim();

  const refFontSize = 72;
  const fontFamily = '"Cormorant Garamond", "Noto Serif SC", Georgia, serif';

  const measureSpacedText = (
    c: CanvasRenderingContext2D,
    text: string,
    letterSpacing: number
  ): number => {
    if (!text) return 0;
    let total = 0;
    for (let i = 0; i < text.length; i += 1) {
      total += c.measureText(text[i]).width;
      if (i < text.length - 1) total += letterSpacing;
    }
    return total;
  };

  let fontSize = refFontSize;
  if (oCtx) {
    oCtx.font = `300 ${refFontSize}px ${fontFamily}`;
    const refTracking = refFontSize * 0.085;
    const refDotGap = refFontSize * 0.34;
    const refTotal =
      measureSpacedText(oCtx, leftText, refTracking) +
      refDotGap +
      measureSpacedText(oCtx, rightText, refTracking);
    if (refTotal > 0) {
      fontSize = clamp((targetWidthCss / refTotal) * refFontSize, 40, 108);
    }
  }

  const tracking = fontSize * 0.085;
  const dotGap = fontSize * 0.34;
  const padX = Math.ceil(fontSize * 0.28);
  const padTop = Math.ceil(fontSize * 0.28);
  const subtitleSize = Math.max(12, Math.round(fontSize * 0.21));
  const subtitleExtra = subtitle ? Math.ceil(fontSize * 0.44) : 0;
  const padBottom = Math.ceil(fontSize * 0.3) + subtitleExtra;

  let leftW = fontSize * 1.1;
  let rightW = fontSize * 1.15;
  let subtitleW = 0;
  if (oCtx) {
    oCtx.font = `300 ${fontSize}px ${fontFamily}`;
    leftW = measureSpacedText(oCtx, leftText, tracking);
    rightW = measureSpacedText(oCtx, rightText, tracking);
    if (subtitle) {
      oCtx.font = `300 ${subtitleSize}px ${fontFamily}`;
      subtitleW = measureSpacedText(oCtx, subtitle, subtitleSize * 0.14);
    }
  }

  const totalDomainW = leftW + dotGap + rightW;
  const contentW = Math.min(maxCanvasWidthCss - padX * 2, Math.max(totalDomainW, subtitleW));
  const cssWidth = Math.max(88, Math.ceil(Math.max(totalDomainW, contentW) + padX * 2));
  const cssHeight = Math.max(58, Math.ceil(fontSize * 0.92 + padTop + padBottom));

  off.width = Math.round(cssWidth * scale);
  off.height = Math.round(cssHeight * scale);

  const baselineY = padTop + fontSize * 0.74;
  const startX = (cssWidth - totalDomainW) * 0.5;
  const dotCenterX = startX + leftW + dotGap * 0.5;
  const dotCenterY = baselineY - fontSize * 0.085;

  if (oCtx) {
    oCtx.save();
    oCtx.scale(scale, scale);
    oCtx.font = `300 ${fontSize}px ${fontFamily}`;
    oCtx.textBaseline = 'alphabetic';
    oCtx.textAlign = 'left';

    const drawSpaced = (text: string, x0: number, spacing: number, strokeIt: boolean) => {
      let cx = x0;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        oCtx.fillText(ch, cx, baselineY);
        if (strokeIt) oCtx.strokeText(ch, cx, baselineY);
        cx += oCtx.measureText(ch).width + spacing;
      }
    };

    const fillGrad = oCtx.createLinearGradient(0, baselineY - fontSize * 0.65, 0, baselineY + 8);
    fillGrad.addColorStop(0, '#D4E8F5');
    fillGrad.addColorStop(0.6, '#C5DDEE');
    fillGrad.addColorStop(1, '#9ABED6');

    oCtx.shadowColor = 'rgba(165, 220, 229, 0.34)';
    oCtx.shadowBlur = 4.5;
    oCtx.fillStyle = fillGrad;
    oCtx.strokeStyle = 'rgba(197, 221, 238, 0.28)';
    oCtx.lineWidth = 0.45;

    drawSpaced(leftText, startX, tracking, true);
    drawSpaced(rightText, startX + leftW + dotGap, tracking, true);

    if (subtitle) {
      oCtx.shadowBlur = 3;
      oCtx.font = `300 ${subtitleSize}px ${fontFamily}`;
      oCtx.fillStyle = 'rgba(197, 221, 238, 0.72)';
      const subMaxW = cssWidth - padX * 2;
      const subSpacing = subtitleSize * 0.14;
      const subTotalW = measureSpacedText(oCtx, subtitle, subSpacing);
      const subScale = subTotalW > subMaxW && subTotalW > 0 ? subMaxW / subTotalW : 1;
      const drawY = baselineY + fontSize * 0.38;

      oCtx.save();
      oCtx.translate(cssWidth * 0.5, drawY);
      oCtx.scale(subScale, subScale);
      let cx = -subTotalW * 0.5;
      for (let i = 0; i < subtitle.length; i += 1) {
        const ch = subtitle[i];
        oCtx.fillText(ch, cx, 0);
        cx += oCtx.measureText(ch).width + subSpacing;
      }
      oCtx.restore();
    }

    oCtx.restore();
  }

  return {
    canvas: off,
    cssWidth,
    cssHeight,
    dotRatioX: dotCenterX / cssWidth,
    dotRatioY: dotCenterY / cssHeight,
    scale,
  };
}

/**
 * Draws a broken, organic moonlit water ripple ring using tapered arc segments
 * so ripples feel genuinely liquid rather than flat glowing discs.
 */
function drawOrganicWaterArcs(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  baseAlpha: number,
  lineWidth: number,
  colorRgb: string,
  phase: number,
  segmentCount: number
): void {
  if (baseAlpha <= 0.008 || rx <= 4) return;
  const step = (Math.PI * 2) / segmentCount;
  ctx.save();
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';

  for (let i = 0; i < segmentCount; i += 1) {
    const segStart = phase + i * step + 0.14;
    const segSpan = step * (0.56 + 0.16 * Math.sin(phase * 2.1 + i * 1.9));
    const segAlpha = baseAlpha * (0.52 + 0.48 * Math.abs(Math.sin(phase + i * 1.37)));

    ctx.strokeStyle = `rgba(${colorRgb}, ${segAlpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, segStart, segStart + segSpan);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws a delicate 7-lobe Japanese autumn maple leaf (Momiji) in perspective
 * flat on the water surface, along with its warm water reflection & meniscus ring.
 */
function drawMapleLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  rotation: number,
  timeSec: number,
  reducedMotion: boolean
): void {
  const traceMomijiPath = (c: CanvasRenderingContext2D) => {
    c.beginPath();
    c.moveTo(0, 20);
    c.quadraticCurveTo(10, 16, 17, 21);
    c.quadraticCurveTo(13, 12, 10, 9);
    c.quadraticCurveTo(22, 8, 31, 4);
    c.quadraticCurveTo(21, -2, 13, -1);
    c.quadraticCurveTo(21, -11, 25, -22);
    c.quadraticCurveTo(14, -15, 7, -8);
    c.quadraticCurveTo(6, -24, 0, -35);
    c.quadraticCurveTo(-6, -24, -7, -8);
    c.quadraticCurveTo(-14, -15, -25, -22);
    c.quadraticCurveTo(-21, -11, -13, -1);
    c.quadraticCurveTo(-21, -2, -31, 4);
    c.quadraticCurveTo(-22, 8, -10, 9);
    c.quadraticCurveTo(-13, 12, -17, 21);
    c.quadraticCurveTo(-10, 16, 0, 20);
    c.closePath();
  };

  ctx.save();
  ctx.translate(x, y);

  const pulse = reducedMotion ? 0.35 : 0.5 + 0.5 * Math.sin(timeSec * 1.15);
  ctx.save();
  ctx.strokeStyle = `rgba(165, 220, 229, ${(0.11 + pulse * 0.05).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(0, 2, 46 * scale + pulse * 5, 16 * scale + pulse * 1.8, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = `rgba(232, 173, 85, ${(0.075 + (1 - pulse) * 0.045).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(
    0,
    2,
    62 * scale + (1 - pulse) * 7,
    21 * scale + (1 - pulse) * 2.2,
    0,
    0,
    Math.PI * 2
  );
  ctx.stroke();
  ctx.restore();

  ctx.scale(scale, scale * 0.54);
  ctx.rotate(rotation);

  ctx.save();
  ctx.translate(0, 10);
  const reflGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, 38);
  reflGrad.addColorStop(0, 'rgba(232, 173, 85, 0.38)');
  reflGrad.addColorStop(0.55, 'rgba(184, 92, 40, 0.16)');
  reflGrad.addColorStop(1, 'rgba(184, 92, 40, 0)');
  ctx.fillStyle = reflGrad;
  ctx.beginPath();
  ctx.arc(0, 0, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(1.5, 4);
  traceMomijiPath(ctx);
  ctx.fillStyle = 'rgba(4, 10, 18, 0.52)';
  ctx.fill();
  ctx.restore();

  traceMomijiPath(ctx);
  const bodyGrad = ctx.createLinearGradient(-20, -32, 22, 20);
  bodyGrad.addColorStop(0, '#FFE097');
  bodyGrad.addColorStop(0.38, '#E8A54B');
  bodyGrad.addColorStop(0.78, '#C8642E');
  bodyGrad.addColorStop(1, '#8D361A');
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 232, 176, 0.42)';
  ctx.lineWidth = 0.85;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(122, 48, 16, 0.48)';
  ctx.lineWidth = 0.9;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(0, -27);
  ctx.moveTo(0, 14);
  ctx.lineTo(19, -16);
  ctx.moveTo(0, 14);
  ctx.lineTo(-19, -16);
  ctx.moveTo(0, 15);
  ctx.lineTo(24, 3);
  ctx.moveTo(0, 15);
  ctx.lineTo(-24, 3);
  ctx.stroke();

  ctx.strokeStyle = '#9E4722';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, 19);
  ctx.quadraticCurveTo(4, 29, 12, 34);
  ctx.stroke();

  ctx.restore();
}

/**
 * Draws the custom dual-world cinema cursor:
 * - Above water (twilight courtyard): a warm floating ivory dusk firefly speck & delicate ring
 * - On water (starry puddle): morphs smoothly into a cool starlight center dot + perspective
 *   elliptical water-touch meniscus ring that expands softly on press.
 */
function drawCinemaCursor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  ringX: number,
  ringY: number,
  opacity: number,
  waterBlend: number,
  pressed: number,
  timeSec: number,
  reducedMotion: boolean
): void {
  if (opacity <= 0.01) return;

  const breath = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 2.2);
  const pressExpand = 1 + pressed * 0.24;

  const rx = lerp(11.5, 17.5, waterBlend) * (1 + breath * 0.07) * pressExpand;
  const ry = lerp(11.5, 6.6, waterBlend) * (1 + breath * 0.07) * pressExpand;

  const rCol = Math.round(lerp(255, 188, waterBlend));
  const gCol = Math.round(lerp(236, 238, waterBlend));
  const bCol = Math.round(lerp(196, 250, waterBlend));

  ctx.save();
  ctx.globalCompositeOperation = 'screen';

  const auraR = lerp(18, 26, waterBlend) * pressExpand;
  const aura = ctx.createRadialGradient(x, y, 0, x, y, auraR);
  aura.addColorStop(0, `rgba(${rCol}, ${gCol}, ${bCol}, ${(0.28 * opacity).toFixed(3)})`);
  aura.addColorStop(0.5, `rgba(${rCol}, ${gCol}, ${bCol}, ${(0.09 * opacity).toFixed(3)})`);
  aura.addColorStop(1, `rgba(${rCol}, ${gCol}, ${bCol}, 0)`);
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.ellipse(x, y, auraR, lerp(auraR, auraR * 0.48, waterBlend), 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${((0.36 + waterBlend * 0.2 + pressed * 0.16) * opacity).toFixed(3)})`;
  ctx.lineWidth = 1.05;
  ctx.beginPath();
  ctx.ellipse(ringX, ringY, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  if (waterBlend > 0.15) {
    ctx.strokeStyle = `rgba(244, 198, 126, ${(0.22 * waterBlend * opacity).toFixed(3)})`;
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.ellipse(ringX, ringY, rx * 0.58, ry * 0.58, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  const coreR = lerp(2.2, 2.5, waterBlend) * (1 - pressed * 0.15);
  ctx.fillStyle = `rgba(252, 250, 244, ${(0.94 * opacity).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, coreR, 0, Math.PI * 2);
  ctx.fill();

  const glintStrength = Math.max(waterBlend * 0.45, pressed * 0.85);
  if (glintStrength > 0.08) {
    const glen = (5.5 + glintStrength * 3.5) * (0.9 + breath * 0.12);
    ctx.strokeStyle = `rgba(255, 248, 232, ${(0.55 * glintStrength * opacity).toFixed(3)})`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x - glen, y);
    ctx.lineTo(x + glen, y);
    ctx.moveTo(x, y - glen * lerp(1, 0.58, waterBlend));
    ctx.lineTo(x, y + glen * lerp(1, 0.58, waterBlend));
    ctx.stroke();
  }

  ctx.restore();
}

export const SkyBeneathCanvas = forwardRef<SkyBeneathHandle>(function SkyBeneathCanvas(_, ref) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spawnAtRef = useRef<((x: number, y: number, fromUser: boolean) => void) | null>(null);

  useImperativeHandle(ref, () => ({
    dropRippleAtCenter() {
      const canvas = canvasRef.current;
      if (!canvas || !spawnAtRef.current) return;
      const rect = canvas.getBoundingClientRect();
      spawnAtRef.current(rect.width * 0.54, rect.height * 0.72, true);
    },
  }));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const revealCanvas = document.createElement('canvas');
    const rCtx = revealCanvas.getContext('2d');

    const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = reducedMotionMq.matches;

    const finePointerMq = window.matchMedia('(pointer: fine)');
    let hasFinePointer = finePointerMq.matches;

    let viewW = window.innerWidth;
    let viewH = window.innerHeight;
    let dpr = 1;
    let revealScale = 1;
    let lastPortrait = viewW / Math.max(1, viewH) < 0.92;

    const ripples: Ripple[] = [];
    const wakePoints: WakePoint[] = [];
    const waterSparks: WaterSpark[] = [];
    const stars: ShootingStar[] = [];
    const delayedTimers = new Set<number>();

    let wordmarkPlate: WordmarkPlate | null = null;
    let wordmarkTargetW = 0;
    let starDotFlashUntil = 0;
    let introStartedAt: number | null = null;

    // Dual-world custom cursor & water glide tracker
    const cursor = {
      x: viewW * 0.5,
      y: viewH * 0.5,
      ringX: viewW * 0.5,
      ringY: viewH * 0.5,
      visible: false,
      opacity: 0,
      inWater: false,
      waterBlend: 0,
      pressed: false,
      pressAmt: 0,
      hasSample: false,
      lastPointerType: '',
      lastWakeX: -999,
      lastWakeY: -999,
      vx: 0,
      vy: 0,
      pendingLeafPush: false,
    };

    const leafPhysics = {
      ox: 0,
      oy: 0,
      vx: 0,
      vy: 0,
      rotOffset: 0,
      vRot: 0,
    };

    const twilightMotes = [
      { baseU: 0.14, baseV: 0.28, phase: 0.4, speed: 0.34, radius: 1.8 },
      { baseU: 0.26, baseV: 0.22, phase: 2.3, speed: 0.27, radius: 1.4 },
      { baseU: 0.74, baseV: 0.34, phase: 4.1, speed: 0.31, radius: 1.5 },
    ];

    let rafId: number | null = null;
    let nextStarAt = performance.now() + 5200;
    let lastFrameAt = performance.now();
    let disposed = false;

    const scheduleFrame = () => {
      if (disposed || rafId !== null || document.hidden) return;
      rafId = window.requestAnimationFrame(render);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const updateNativeCursor = () => {
      canvas.style.cursor = hasFinePointer && cursor.visible ? 'none' : '';
    };

    const resetPointerState = () => {
      cursor.visible = false;
      cursor.inWater = false;
      cursor.pressed = false;
      cursor.hasSample = false;
      cursor.vx = 0;
      cursor.vy = 0;
      cursor.pendingLeafPush = false;
      cursor.lastWakeX = -999;
      cursor.lastWakeY = -999;
      updateNativeCursor();
      scheduleFrame();
    };

    const refreshWordmarkPlate = (force = false) => {
      const isPortrait = viewW / Math.max(1, viewH) < 0.92;
      const desiredW = isPortrait
        ? clamp(viewW * 0.34, 130, 196)
        : clamp(viewW * 0.155, 165, 250);
      if (!force && wordmarkPlate && Math.abs(desiredW - wordmarkTargetW) < 4) {
        return;
      }
      wordmarkTargetW = desiredW;
      wordmarkPlate = buildWordmarkPlate(desiredW, Math.max(180, viewW - 40));
      scheduleFrame();
    };

    if (document.fonts?.load) {
      const sampleText = `${SITE_CONFIG.domainLeft}${SITE_CONFIG.domainRight}`;
      const loads: Promise<FontFace[]>[] = [
        document.fonts.load('300 64px "Cormorant Garamond"', sampleText),
        document.fonts.load('400 64px "Cormorant Garamond"', sampleText),
      ];
      if (SITE_CONFIG.subtitle.trim()) {
        loads.push(document.fonts.load('300 20px "Noto Serif SC"', SITE_CONFIG.subtitle.trim()));
      }
      void Promise.allSettled(loads).then(() => {
        if (!disposed) {
          refreshWordmarkPlate(true);
        }
      });
    }

    const desktopImg = new Image();
    desktopImg.onload = () => scheduleFrame();
    desktopImg.src = '/art/sky-beneath-desktop.jpg';

    const mobileImg = new Image();
    mobileImg.onload = () => scheduleFrame();
    mobileImg.src = '/art/sky-beneath-mobile.jpg';

    const daySkyImg = new Image();
    daySkyImg.onload = () => scheduleFrame();
    daySkyImg.src = '/art/day-sky.jpg';

    const resize = () => {
      viewW = Math.max(1, window.innerWidth);
      viewH = Math.max(1, window.innerHeight);

      const cssArea = viewW * viewH;
      const maxDprByBudget = Math.sqrt(MAX_MAIN_PIXELS / cssArea);
      dpr = clamp(Math.min(window.devicePixelRatio || 1, 2, maxDprByBudget), 0.75, 2);

      canvas.width = Math.max(1, Math.round(viewW * dpr));
      canvas.height = Math.max(1, Math.round(viewH * dpr));
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;

      revealScale = clamp(Math.sqrt(MAX_REVEAL_PIXELS / cssArea), 0.5, 1);
      revealCanvas.width = Math.max(1, Math.round(viewW * revealScale));
      revealCanvas.height = Math.max(1, Math.round(viewH * revealScale));

      const nowPortrait = viewW / viewH < 0.92;
      if (nowPortrait !== lastPortrait) {
        lastPortrait = nowPortrait;
        ripples.length = 0;
        wakePoints.length = 0;
        waterSparks.length = 0;
        stars.length = 0;
        resetPointerState();
      }

      refreshWordmarkPlate();
      scheduleFrame();
    };

    resize();
    window.addEventListener('resize', resize);

    const onMotionPrefChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        stars.length = 0;
        wakePoints.length = 0;
        waterSparks.length = 0;
        leafPhysics.ox = 0;
        leafPhysics.oy = 0;
        leafPhysics.vx = 0;
        leafPhysics.vy = 0;
        leafPhysics.rotOffset = 0;
        leafPhysics.vRot = 0;
      } else {
        nextStarAt = performance.now() + 4500;
      }
      scheduleFrame();
    };
    reducedMotionMq.addEventListener('change', onMotionPrefChange);

    const onFinePointerChange = (e: MediaQueryListEvent) => {
      hasFinePointer = e.matches;
      if (!hasFinePointer) {
        cursor.opacity = 0;
        resetPointerState();
      }
    };
    finePointerMq.addEventListener('change', onFinePointerChange);

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
        cursor.opacity = 0;
        resetPointerState();
      } else {
        waterAmbience.ensureAwake();
        lastFrameAt = performance.now();
        nextStarAt = performance.now() + 5500;
        scheduleFrame();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', resetPointerState);

    const getActivePlate = () => {
      const isPortraitViewport = viewW / Math.max(1, viewH) < 0.92;
      const preferred = isPortraitViewport ? mobileImg : desktopImg;
      const fallback = isPortraitViewport ? desktopImg : mobileImg;

      let img: HTMLImageElement | null = null;
      if (preferred.complete && preferred.naturalWidth > 0) {
        img = preferred;
      } else if (fallback.complete && fallback.naturalWidth > 0) {
        img = fallback;
      }

      const ready = img !== null;
      const isMobilePlate = img === mobileImg;
      const rect = img
        ? computeCoverRect(viewW, viewH, img.naturalWidth, img.naturalHeight)
        : { x: 0, y: 0, w: viewW, h: viewH };
      const shore = getShorelinePoints(rect, isMobilePlate);

      return { img, ready, isMobilePlate, rect, shore };
    };

    const trimRipples = () => {
      while (ripples.length > MAX_ACTIVE_RIPPLES) {
        const echoIdx = ripples.findIndex((r) => r.isEcho);
        if (echoIdx >= 0) {
          ripples.splice(echoIdx, 1);
        } else {
          ripples.shift();
        }
      }
    };

    const spawnRipple = (x: number, y: number, fromUser: boolean, isEcho = false) => {
      const { shore, ready } = getActivePlate();
      if (!ready) return;
      const clampedX = clamp(x, 12, viewW - 12);
      const shoreY = shorelineYAtX(shore, clampedX);
      const clampedY = clamp(y, shoreY + 14, Math.max(shoreY + 14, viewH - 12));
      const maxRadius = isEcho
        ? Math.min(92, Math.max(58, Math.min(viewW, viewH) * 0.105))
        : Math.min(340, Math.max(165, Math.min(viewW, viewH) * 0.36));

      ripples.push({
        x: clampedX,
        y: clampedY,
        bornAt: performance.now(),
        duration: isEcho ? 1850 : reducedMotion ? 1600 : 3400,
        maxRadius,
        prevRadius: 0,
        phase: Math.random() * Math.PI * 2,
        isEcho,
        nudgedLeaf: isEcho,
        hitStarDot: isEcho,
      });

      trimRipples();

      if (fromUser) {
        waterAmbience.playRippleDrop(clampedX / Math.max(1, viewW));
      }

      scheduleFrame();
    };

    spawnAtRef.current = (x, y, fromUser) => spawnRipple(x, y, fromUser, false);

    const spawnWaterShootingStar = (now: number, isMobilePlate: boolean) => {
      const startU = isMobilePlate ? 0.25 + Math.random() * 0.5 : 0.44 + Math.random() * 0.36;
      const startV = 0.56 + Math.random() * 0.14;
      const dx = -(0.14 + Math.random() * 0.12);
      const dy = 0.08 + Math.random() * 0.08;
      stars.push({
        startU,
        startV,
        endU: startU + dx,
        endV: startV + dy,
        bornAt: now,
        duration: 1250 + Math.random() * 350,
      });
      waterAmbience.playStarShimmer();
    };

    const handlePointerMove = (event: PointerEvent) => {
      const isMouse = event.pointerType === 'mouse';
      if (!isMouse) {
        // Non-mouse pointer (touch / pen): hide desktop mouse cursor & reset motion sampling cleanly
        if (cursor.visible || cursor.lastPointerType === 'mouse') {
          cursor.lastPointerType = event.pointerType;
          resetPointerState();
        }
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const now = performance.now();
      const { shore, ready } = getActivePlate();
      const inWater = ready && y >= shorelineYAtX(shore, x) + 4;

      const switchedType = cursor.lastPointerType !== '' && cursor.lastPointerType !== 'mouse';
      cursor.lastPointerType = 'mouse';

      // First sample after enter/leave/blur/type-switch: anchor coordinates cleanly with zero velocity spike
      if (!cursor.hasSample || switchedType) {
        cursor.x = x;
        cursor.y = y;
        cursor.ringX = x;
        cursor.ringY = y;
        cursor.vx = 0;
        cursor.vy = 0;
        cursor.inWater = inWater;
        cursor.waterBlend = inWater ? 1 : 0;
        cursor.hasSample = true;
        cursor.pendingLeafPush = false;
        cursor.lastWakeX = inWater ? x : -999;
        cursor.lastWakeY = inWater ? y : -999;
        if (hasFinePointer) {
          cursor.visible = true;
          updateNativeCursor();
        }
        scheduleFrame();
        return;
      }

      if (hasFinePointer && !cursor.visible) {
        cursor.visible = true;
        updateNativeCursor();
      }

      const dx = x - cursor.x;
      const dy = y - cursor.y;
      cursor.x = x;
      cursor.y = y;
      cursor.vx = dx;
      cursor.vy = dy;
      cursor.inWater = inWater;

      // Silky liquid wake trail & subtle starlight water sparkles while gliding across water
      if (inWater && !reducedMotion) {
        cursor.pendingLeafPush = true;

        if (cursor.lastWakeX < -500) {
          cursor.lastWakeX = x;
          cursor.lastWakeY = y;
        } else {
          const moveDist = Math.hypot(x - cursor.lastWakeX, y - cursor.lastWakeY);
          if (moveDist >= 13) {
            const speed = clamp(moveDist / 24, 0.5, 1.5);
            cursor.lastWakeX = x;
            cursor.lastWakeY = y;

            wakePoints.push({
              x,
              y,
              bornAt: now,
              duration: 1320 + Math.random() * 260,
              radius: 52 + speed * 30,
              phase: Math.random() * Math.PI * 2,
              intensity: clamp(0.55 + speed * 0.4, 0.58, 1.0),
            });
            while (wakePoints.length > MAX_WAKE_POINTS) {
              wakePoints.shift();
            }

            if (moveDist >= 14 && Math.random() < 0.72) {
              waterSparks.push({
                x: x + (Math.random() - 0.5) * 16,
                y: y + (Math.random() - 0.5) * 7,
                vx: clamp(dx * 0.16, -15, 15) + (Math.random() - 0.5) * 9,
                vy: -(7 + Math.random() * 12),
                bornAt: now,
                duration: 620 + Math.random() * 380,
                size: 1.05 + Math.random() * 1.0,
                warm: Math.random() < 0.28,
              });
              while (waterSparks.length > MAX_WATER_SPARKS) {
                waterSparks.shift();
              }
            }
          }
        }
      } else {
        cursor.pendingLeafPush = false;
        cursor.lastWakeX = -999;
        cursor.lastWakeY = -999;
      }

      scheduleFrame();
    };

    const handlePointerUp = () => {
      if (cursor.pressed) {
        cursor.pressed = false;
        scheduleFrame();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      waterAmbience.ensureAwake();

      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const { shore, ready } = getActivePlate();
      if (!ready) return;

      cursor.lastPointerType = event.pointerType;
      if (event.pointerType === 'mouse' && hasFinePointer) {
        if (!cursor.hasSample) {
          cursor.ringX = x;
          cursor.ringY = y;
          cursor.hasSample = true;
        }
        cursor.x = x;
        cursor.y = y;
        cursor.visible = true;
        cursor.pressed = true;
        updateNativeCursor();
      } else {
        resetPointerState();
      }

      const shoreY = shorelineYAtX(shore, x);
      if (y >= shoreY + 2) {
        spawnRipple(x, y, true, false);
      } else {
        const normX = clamp(x / Math.max(1, viewW), 0.08, 0.92);
        const depthRatio = 0.22 + Math.random() * 0.36;
        const timerId = window.setTimeout(() => {
          delayedTimers.delete(timerId);
          const latest = getActivePlate();
          if (!latest.ready) return;
          const dropX = normX * viewW;
          const latestShoreY = shorelineYAtX(latest.shore, dropX);
          const waterDepth = Math.max(40, viewH - latestShoreY - 36);
          const dropY = latestShoreY + 24 + waterDepth * depthRatio;
          spawnRipple(dropX, dropY, true, false);
        }, 220);
        delayedTimers.add(timerId);
      }
    };

    const handleCanvasKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.code === 'Space' || event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        waterAmbience.ensureAwake();
        spawnRipple(viewW * 0.54, viewH * 0.72, true, false);
      }
    };

    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerleave', resetPointerState);
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('keydown', handleCanvasKeyDown);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    function render(now: number) {
      rafId = null;
      if (!ctx) return;

      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) / 1000));
      lastFrameAt = now;
      const timeSec = now * 0.001;

      const { img, ready, isMobilePlate, rect, shore } = getActivePlate();

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Base painting
      if (ready && img) {
        if (introStartedAt === null) {
          introStartedAt = now;
        }
        ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h);
      } else {
        ctx.fillStyle = '#07121c';
        ctx.fillRect(0, 0, viewW, viewH);
        ctx.restore();
        return;
      }

      // Smooth cursor visual springs & world morph
      const cursorFollow = reducedMotion ? 1 : Math.min(1, dt * 15);
      cursor.ringX += (cursor.x - cursor.ringX) * cursorFollow;
      cursor.ringY += (cursor.y - cursor.ringY) * cursorFollow;

      const targetOpacity = hasFinePointer && cursor.visible ? 1 : 0;
      cursor.opacity += (targetOpacity - cursor.opacity) * Math.min(1, dt * 14);

      const targetWaterBlend = cursor.inWater ? 1 : 0;
      cursor.waterBlend += (targetWaterBlend - cursor.waterBlend) * Math.min(1, dt * 12);

      const targetPress = cursor.pressed ? 1 : 0;
      cursor.pressAmt += (targetPress - cursor.pressAmt) * Math.min(1, dt * 18);

      // 2. Quiet upper-world atmosphere (lantern breathing glow + 3 sparse twilight motes)
      if (!reducedMotion) {
        const lanternU = isMobilePlate ? 0.822 : 0.816;
        const lanternV = isMobilePlate ? 0.232 : 0.252;
        const lx = rect.x + lanternU * rect.w;
        const ly = rect.y + lanternV * rect.h;
        const lanternPulse = 0.5 + 0.5 * Math.sin(timeSec * 1.35);
        const glowRadius = Math.max(40, rect.w * (isMobilePlate ? 0.1 : 0.055));

        const lGrad = ctx.createRadialGradient(lx, ly, 2, lx, ly, glowRadius);
        lGrad.addColorStop(0, `rgba(255, 214, 138, ${(0.11 + lanternPulse * 0.07).toFixed(3)})`);
        lGrad.addColorStop(0.5, `rgba(232, 152, 74, ${(0.04 + lanternPulse * 0.03).toFixed(3)})`);
        lGrad.addColorStop(1, 'rgba(232, 152, 74, 0)');
        ctx.fillStyle = lGrad;
        ctx.beginPath();
        ctx.arc(lx, ly, glowRadius, 0, Math.PI * 2);
        ctx.fill();

        for (const mote of twilightMotes) {
          const mx =
            rect.x + mote.baseU * rect.w + Math.sin(timeSec * mote.speed + mote.phase) * 18;
          const my =
            rect.y + mote.baseV * rect.h + Math.cos(timeSec * mote.speed * 0.8 + mote.phase) * 10;
          const alpha = 0.12 + 0.22 * (0.5 + 0.5 * Math.sin(timeSec * 0.9 + mote.phase * 2));
          ctx.fillStyle = `rgba(255, 224, 166, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(mx, my, mote.radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (!reducedMotion && now >= nextStarAt) {
        spawnWaterShootingStar(now, isMobilePlate);
        nextStarAt = now + 9000 + Math.random() * 6500;
      }

      // Prune expired ripples, wake points, sparkles & stars
      for (let i = ripples.length - 1; i >= 0; i -= 1) {
        if (now - ripples[i].bornAt >= ripples[i].duration) {
          ripples.splice(i, 1);
        }
      }
      for (let i = wakePoints.length - 1; i >= 0; i -= 1) {
        if (now - wakePoints[i].bornAt >= wakePoints[i].duration) {
          wakePoints.splice(i, 1);
        }
      }
      for (let i = waterSparks.length - 1; i >= 0; i -= 1) {
        if (now - waterSparks[i].bornAt >= waterSparks[i].duration) {
          waterSparks.splice(i, 1);
        }
      }
      for (let i = stars.length - 1; i >= 0; i -= 1) {
        if (now - stars[i].bornAt >= stars[i].duration) {
          stars.splice(i, 1);
        }
      }

      // Precompute active wake metrics once per frame for reuse across reveal, wordmark & trail layers
      const activeWakes = wakePoints.map((wp) => {
        const t = clamp((now - wp.bornAt) / wp.duration, 0, 1);
        const eased = 1 - Math.pow(1 - t, 2.2);
        const fade = Math.pow(1 - t, 1.45) * wp.intensity;
        return {
          x: wp.x,
          y: wp.y,
          t,
          eased,
          fade,
          radius: wp.radius,
          phase: wp.phase,
          intensity: wp.intensity,
        };
      });

      const pendingEchoes: Array<{ x: number; y: number }> = [];

      // 3. Puddle-clipped interactive optical layer
      ctx.save();
      clipPuddleRegion(ctx, shore, viewW, viewH);

      // 3a. Daytime sky reflection revealed inside expanding primary ripples + silky water-glide wake
      const hasDaySky = daySkyImg.complete && daySkyImg.naturalWidth > 0;
      const hasPrimaryRipples = ripples.some((r) => !r.isEcho);
      const hasWaterHover = !reducedMotion && cursor.waterBlend > 0.03 && cursor.opacity > 0.03;

      if (rCtx && hasDaySky && (hasPrimaryRipples || activeWakes.length > 0 || hasWaterHover)) {
        rCtx.save();
        rCtx.setTransform(revealScale, 0, 0, revealScale, 0, 0);
        rCtx.globalCompositeOperation = 'source-over';
        rCtx.clearRect(0, 0, viewW, viewH);

        // Primary click ripples
        for (const rp of ripples) {
          if (rp.isEcho) continue;
          const t = clamp((now - rp.bornAt) / rp.duration, 0, 1);
          const eased = 1 - Math.pow(1 - t, 2.7);
          const radius = Math.max(8, rp.maxRadius * eased);
          const envelope = t < 0.1 ? t / 0.1 : Math.pow(1 - t, 1.38);

          rCtx.save();
          rCtx.translate(rp.x, rp.y);
          rCtx.scale(1, ELLIPSE_Y_RATIO);

          const grad = rCtx.createRadialGradient(0, 0, 0, 0, 0, radius * 1.12);
          if (t < 0.28) {
            const centerGlow = (1 - t / 0.28) * 0.65 * envelope;
            grad.addColorStop(0, `rgba(255, 255, 255, ${centerGlow.toFixed(3)})`);
            grad.addColorStop(0.5, `rgba(255, 255, 255, ${(0.82 * envelope).toFixed(3)})`);
            grad.addColorStop(0.8, `rgba(255, 255, 255, ${(0.88 * envelope).toFixed(3)})`);
            grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          } else {
            grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
            grad.addColorStop(0.28, 'rgba(255, 255, 255, 0)');
            grad.addColorStop(0.58, `rgba(255, 255, 255, ${(0.32 * envelope).toFixed(3)})`);
            grad.addColorStop(0.8, `rgba(255, 255, 255, ${(0.86 * envelope).toFixed(3)})`);
            grad.addColorStop(0.94, `rgba(255, 255, 255, ${(0.24 * envelope).toFixed(3)})`);
            grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          }

          rCtx.fillStyle = grad;
          rCtx.beginPath();
          rCtx.arc(0, 0, radius * 1.12, 0, Math.PI * 2);
          rCtx.fill();
          rCtx.restore();
        }

        // Silky fleeting daytime shimmer ribbon along mouse water-glide wake
        for (const wp of activeWakes) {
          const r = wp.radius * (0.48 + wp.eased * 0.8);
          rCtx.save();
          rCtx.translate(wp.x, wp.y);
          rCtx.scale(1, ELLIPSE_Y_RATIO);
          const wGrad = rCtx.createRadialGradient(0, 0, 0, 0, 0, r);
          wGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.52 * wp.fade).toFixed(3)})`);
          wGrad.addColorStop(0.55, `rgba(255, 255, 255, ${(0.28 * wp.fade).toFixed(3)})`);
          wGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          rCtx.fillStyle = wGrad;
          rCtx.beginPath();
          rCtx.arc(0, 0, r, 0, Math.PI * 2);
          rCtx.fill();
          rCtx.restore();
        }

        // Calm resting daytime glint right under hovered pointer on water
        if (hasWaterHover) {
          const hoverStr = cursor.waterBlend * cursor.opacity;
          rCtx.save();
          rCtx.translate(cursor.ringX, cursor.ringY);
          rCtx.scale(1, ELLIPSE_Y_RATIO);
          const hoverR = 76;
          const hGrad = rCtx.createRadialGradient(0, 0, 0, 0, 0, hoverR);
          hGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.28 * hoverStr).toFixed(3)})`);
          hGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          rCtx.fillStyle = hGrad;
          rCtx.beginPath();
          rCtx.arc(0, 0, hoverR, 0, Math.PI * 2);
          rCtx.fill();
          rCtx.restore();
        }

        rCtx.globalCompositeOperation = 'source-in';
        const puddleTop = shorelineYAtX(shore, viewW * 0.5);
        const puddleH = Math.max(120, viewH - puddleTop);
        const dayCover = computeCoverRect(
          viewW + 16,
          puddleH + 16,
          daySkyImg.naturalWidth,
          daySkyImg.naturalHeight
        );
        const driftX = reducedMotion ? 0 : Math.sin(timeSec * 0.85) * 4;

        rCtx.save();
        rCtx.translate(0, puddleTop + puddleH);
        rCtx.scale(1, -1);
        rCtx.drawImage(
          daySkyImg,
          dayCover.x - 8 + driftX,
          dayCover.y - 8,
          dayCover.w,
          dayCover.h
        );
        rCtx.restore();

        rCtx.globalCompositeOperation = 'source-atop';
        rCtx.fillStyle = 'rgba(18, 56, 86, 0.16)';
        rCtx.fillRect(0, 0, viewW, viewH);
        rCtx.restore();

        ctx.save();
        ctx.globalAlpha = 0.9;
        ctx.drawImage(revealCanvas, 0, 0, viewW, viewH);
        ctx.restore();
      }

      // 3b. Water-embedded "uc.do" starlight reflection ("星落成字")
      if (wordmarkPlate) {
        const isPortraitView = viewW / Math.max(1, viewH) < 0.92;
        const compressY = isPortraitView ? 0.8 : 0.72;
        const topNarrowFactor = isPortraitView ? 0.96 : 0.95;
        const ampScale = isPortraitView ? 0.7 : 1.0;

        const targetCenterX = isPortraitView ? viewW * 0.45 : viewW * 0.235;
        const targetCenterY = isPortraitView ? viewH * 0.68 : viewH * 0.75;

        const drawnW = wordmarkPlate.cssWidth;
        const drawnH = wordmarkPlate.cssHeight * compressY;

        const halfW = drawnW * 0.5;
        const wordCenterX = clamp(
          targetCenterX,
          halfW + 20,
          Math.max(halfW + 20, viewW - halfW - 20)
        );
        const shoreAtWord = shorelineYAtX(shore, wordCenterX);
        const minWordY = shoreAtWord + drawnH * 0.5 + 24;
        const maxWordY = Math.max(minWordY, viewH - drawnH * 0.5 - 26);
        const wordCenterY = clamp(targetCenterY, minWordY, maxWordY);
        const wordTopY = wordCenterY - drawnH * 0.5;

        const introAlpha = reducedMotion
          ? 1
          : clamp((now - introStartedAt - 180) / 1400, 0, 1);

        const dotV = wordmarkPlate.dotRatioY;
        const dotRowScaleX = topNarrowFactor + (1 - topNarrowFactor) * dotV;
        const dotBaseX =
          wordCenterX + (wordmarkPlate.dotRatioX - 0.5) * drawnW * dotRowScaleX;
        const dotBaseY = wordTopY + dotV * drawnH;

        for (const rp of ripples) {
          if (rp.isEcho || rp.hitStarDot) continue;
          const t = clamp((now - rp.bornAt) / rp.duration, 0, 1);
          const eased = 1 - Math.pow(1 - t, 2.7);
          const radius = rp.maxRadius * eased;
          const distToDot = Math.hypot(
            dotBaseX - rp.x,
            (dotBaseY - rp.y) / ELLIPSE_Y_RATIO
          );
          const crossed =
            (rp.prevRadius <= distToDot + 6 && radius >= distToDot - 6) ||
            (rp.prevRadius === 0 && distToDot <= 24);
          if (crossed) {
            rp.hitStarDot = true;
            starDotFlashUntil = now + 340;
            if (!reducedMotion) {
              pendingEchoes.push({ x: dotBaseX, y: dotBaseY });
            }
          }
        }

        const sliceStepCss = 2.5;
        const colCount = 4;
        const srcH = wordmarkPlate.canvas.height;
        const srcW = wordmarkPlate.canvas.width;
        const sliceCount = Math.max(1, Math.ceil(drawnH / sliceStepCss));

        ctx.save();
        ctx.globalCompositeOperation = 'screen';

        for (let s = 0; s < sliceCount; s += 1) {
          const v0 = s / sliceCount;
          const v1 = Math.min(1, (s + 1) / sliceCount);
          const vMid = (v0 + v1) * 0.5;
          const destY = wordTopY + v0 * drawnH;
          const destSliceH = Math.max(1, (v1 - v0) * drawnH) + 0.5;

          const rowScaleX = topNarrowFactor + (1 - topNarrowFactor) * vMid;
          const rowW = drawnW * rowScaleX;
          const rowLeft = wordCenterX - rowW * 0.5;

          const sy = v0 * srcH;
          const sh = Math.max(1, (v1 - v0) * srcH);
          const waterTex = reducedMotion ? 1 : 0.93 + 0.07 * Math.sin(vMid * 19 + timeSec * 0.7);

          for (let c = 0; c < colCount; c += 1) {
            const u0 = c / colCount;
            const u1 = (c + 1) / colCount;
            const sx = u0 * srcW;
            const sw = (u1 - u0) * srcW;
            const destX = rowLeft + u0 * rowW;
            const destColW = (u1 - u0) * rowW + 0.5;
            const sampleX = destX + destColW * 0.5;

            let offsetX = reducedMotion
              ? 0
              : Math.sin(timeSec * 1.15 + vMid * 5.6 + u0 * 2.2) * 0.28;
            let offsetY = 0;
            let daylightDim = 1;

            for (const rp of ripples) {
              const t = clamp((now - rp.bornAt) / rp.duration, 0, 1);
              const eased = 1 - Math.pow(1 - t, 2.7);
              const radius = Math.max(6, rp.maxRadius * eased);
              const fade = Math.pow(1 - t, 1.25);

              const dist = Math.hypot(sampleX - rp.x, (destY - rp.y) / ELLIPSE_Y_RATIO);
              const band = dist - radius;
              const bandHalfW = rp.isEcho ? 16 : Math.max(22, radius * 0.22);

              if (Math.abs(band) < bandHalfW) {
                const norm = band / bandHalfW;
                const env = Math.pow(Math.cos(norm * Math.PI * 0.5), 2) * fade;
                const wave = Math.sin(norm * Math.PI * 1.8);
                const echoScale = rp.isEcho ? 0.35 : 1.0;

                offsetX += wave * 1.9 * ampScale * echoScale * env;
                offsetY += Math.cos(norm * Math.PI * 1.6) * 3.0 * ampScale * echoScale * env;

                if (!rp.isEcho) {
                  daylightDim *= 1 - 0.5 * env;
                }
              }
            }

            // Gentle liquid refraction when mouse water-glide wake brushes across uc.do
            for (const wp of activeWakes) {
              const wRange = wp.radius * 1.15;
              const wDist = Math.hypot(sampleX - wp.x, (destY - wp.y) / ELLIPSE_Y_RATIO);
              if (wDist < wRange) {
                const wEnv = (1 - wDist / wRange) * wp.fade;
                offsetX += Math.sin(timeSec * 4.8 + vMid * 12 + wp.phase) * 1.65 * ampScale * wEnv;
                offsetY += Math.cos(timeSec * 4.2 + u0 * 6 + wp.phase) * 1.05 * ampScale * wEnv;
              }
            }

            ctx.globalAlpha = 0.64 * introAlpha * daylightDim * waterTex;
            ctx.drawImage(
              wordmarkPlate.canvas,
              sx,
              sy,
              sw,
              sh,
              destX + offsetX,
              destY + offsetY,
              destColW,
              destSliceH
            );
          }
        }

        // Fallen golden star-dot (".") between "uc" and "do"
        let dotDx = reducedMotion ? 0 : Math.sin(timeSec * 1.15 + dotV * 5.6 + 1.1) * 0.28;
        let dotDy = 0;
        let dotDayDim = 1;
        for (const rp of ripples) {
          if (rp.isEcho) continue;
          const t = clamp((now - rp.bornAt) / rp.duration, 0, 1);
          const eased = 1 - Math.pow(1 - t, 2.7);
          const radius = Math.max(6, rp.maxRadius * eased);
          const fade = Math.pow(1 - t, 1.25);
          const dist = Math.hypot(dotBaseX - rp.x, (dotBaseY - rp.y) / ELLIPSE_Y_RATIO);
          const band = dist - radius;
          const bandHalfW = Math.max(22, radius * 0.22);
          if (Math.abs(band) < bandHalfW) {
            const norm = band / bandHalfW;
            const env = Math.pow(Math.cos(norm * Math.PI * 0.5), 2) * fade;
            dotDx += Math.sin(norm * Math.PI * 1.8) * 1.6 * ampScale * env;
            dotDy += Math.cos(norm * Math.PI * 1.6) * 2.4 * ampScale * env;
            dotDayDim *= 1 - 0.35 * env;
          }
        }

        const flashProgress =
          starDotFlashUntil > now ? clamp((starDotFlashUntil - now) / 340, 0, 1) : 0;
        const starBreath = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 1.3);
        const dotR = clamp(drawnW * 0.0155, 2.4, 3.6);
        const finalDotX = dotBaseX + dotDx;
        const finalDotY = dotBaseY + dotDy;

        const haloR = dotR * (2.7 + starBreath * 0.45 + flashProgress * 3.2);
        const dotGlow = ctx.createRadialGradient(
          finalDotX,
          finalDotY,
          0,
          finalDotX,
          finalDotY,
          haloR
        );
        dotGlow.addColorStop(
          0,
          `rgba(255, 240, 198, ${((0.55 + flashProgress * 0.42) * introAlpha * dotDayDim).toFixed(3)})`
        );
        dotGlow.addColorStop(
          0.42,
          `rgba(244, 188, 104, ${((0.26 + flashProgress * 0.34) * introAlpha * dotDayDim).toFixed(3)})`
        );
        dotGlow.addColorStop(1, 'rgba(244, 188, 104, 0)');

        ctx.globalAlpha = 1;
        ctx.fillStyle = dotGlow;
        ctx.beginPath();
        ctx.ellipse(finalDotX, finalDotY, haloR, haloR * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = flashProgress > 0.12 ? '#FFF5DA' : '#F4BC68';
        ctx.globalAlpha = clamp(
          (0.84 + starBreath * 0.08 + flashProgress * 0.16) * introAlpha * dotDayDim,
          0,
          1
        );
        ctx.beginPath();
        ctx.ellipse(
          finalDotX,
          finalDotY,
          dotR * (1 + flashProgress * 0.25),
          dotR * compressY * (1 + flashProgress * 0.25),
          0,
          0,
          Math.PI * 2
        );
        ctx.fill();

        if (flashProgress > 0.05) {
          const glintLen = dotR * (3.4 * flashProgress);
          ctx.strokeStyle = `rgba(255, 244, 214, ${(0.75 * flashProgress * introAlpha).toFixed(3)})`;
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(finalDotX - glintLen, finalDotY);
          ctx.lineTo(finalDotX + glintLen, finalDotY);
          ctx.moveTo(finalDotX, finalDotY - glintLen * 0.7);
          ctx.lineTo(finalDotX, finalDotY + glintLen * 0.7);
          ctx.stroke();
        }

        ctx.restore();
      }

      // 3c. Silky water-glide wake ribbon, shimmering trail arcs & crystalline starlight specks
      if (!reducedMotion && activeWakes.length > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';

        if (activeWakes.length >= 2) {
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let i = 1; i < activeWakes.length; i += 1) {
            const p0 = activeWakes[i - 1];
            const p1 = activeWakes[i];
            if (Math.hypot(p1.x - p0.x, p1.y - p0.y) > 105) continue;
            const alpha = Math.pow(1 - p1.t, 1.65) * 0.36 * p1.intensity;
            if (alpha <= 0.008) continue;

            ctx.strokeStyle = `rgba(205, 242, 255, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 2.8 * (1 - p1.t) + 0.7;
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
        }

        // Expanding broken shimmer arcs shed along the glide path
        for (let i = 0; i < activeWakes.length; i += 2) {
          const wp = activeWakes[i];
          const rx = wp.radius * (0.34 + wp.eased * 0.9);
          drawOrganicWaterArcs(
            ctx,
            wp.x,
            wp.y,
            rx,
            rx * ELLIPSE_Y_RATIO,
            0.36 * wp.fade,
            1.05,
            '200, 240, 252',
            wp.phase + wp.t * 0.65,
            3
          );
        }

        ctx.restore();
      }

      // Whisper-soft moonlight refraction bars under resting cursor on water
      if (hasWaterHover) {
        const hoverStr = cursor.waterBlend * cursor.opacity;
        ctx.save();
        for (let i = -2; i <= 2; i += 1) {
          const offsetY = i * 6.5;
          const waveX = Math.sin(timeSec * 3.1 + i * 1.4) * 5;
          const span = (42 - Math.abs(i) * 9) * hoverStr;
          const lineGrad = ctx.createLinearGradient(
            cursor.ringX - span + waveX,
            cursor.ringY + offsetY,
            cursor.ringX + span + waveX,
            cursor.ringY + offsetY
          );
          lineGrad.addColorStop(0, 'rgba(165, 220, 229, 0)');
          lineGrad.addColorStop(0.5, `rgba(195, 238, 250, ${(0.18 * hoverStr).toFixed(3)})`);
          lineGrad.addColorStop(1, 'rgba(165, 220, 229, 0)');
          ctx.strokeStyle = lineGrad;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cursor.ringX - span + waveX, cursor.ringY + offsetY);
          ctx.lineTo(cursor.ringX + span + waveX, cursor.ringY + offsetY);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Sparse crystalline starlight mist sparkles lifted by brisk water glides
      if (!reducedMotion && waterSparks.length > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        for (const sp of waterSparks) {
          const t = clamp((now - sp.bornAt) / sp.duration, 0, 1);
          const ageSec = (now - sp.bornAt) * 0.001;
          const sx = sp.x + sp.vx * ageSec * (1 - t * 0.45);
          const sy = sp.y + sp.vy * ageSec * (1 - t * 0.35);
          const alpha = (t < 0.2 ? t / 0.2 : Math.pow(1 - t, 1.3)) * 0.86;

          const rgb = sp.warm ? '252, 220, 156' : '216, 248, 255';
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, sp.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 3d. Water-only shooting stars (never visible in the twilight sky above)
      for (const st of stars) {
        const t = clamp((now - st.bornAt) / st.duration, 0, 1);
        const eased = 1 - Math.pow(1 - t, 1.8);
        const sx = rect.x + st.startU * rect.w;
        const sy = rect.y + st.startV * rect.h;
        const ex = rect.x + st.endU * rect.w;
        const ey = rect.y + st.endV * rect.h;

        const headX = sx + (ex - sx) * eased;
        const headY = sy + (ey - sy) * eased;
        const tailT = Math.max(0, eased - 0.28);
        const tailX = sx + (ex - sx) * tailT;
        const tailY = sy + (ey - sy) * tailT;

        const alpha = t < 0.18 ? t / 0.18 : Math.pow(1 - t, 1.25);

        ctx.save();
        const grad = ctx.createLinearGradient(headX, headY, tailX, tailY);
        grad.addColorStop(0, `rgba(242, 252, 255, ${(0.95 * alpha).toFixed(3)})`);
        grad.addColorStop(0.35, `rgba(165, 226, 242, ${(0.62 * alpha).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(165, 220, 229, 0)');

        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(headX, headY);
        ctx.lineTo(tailX, tailY);
        ctx.stroke();

        const headGlow = ctx.createRadialGradient(headX, headY, 0, headX, headY, 11);
        headGlow.addColorStop(0, `rgba(255, 255, 255, ${(0.95 * alpha).toFixed(3)})`);
        headGlow.addColorStop(0.45, `rgba(165, 232, 248, ${(0.4 * alpha).toFixed(3)})`);
        headGlow.addColorStop(1, 'rgba(165, 232, 248, 0)');
        ctx.fillStyle = headGlow;
        ctx.beginPath();
        ctx.arc(headX, headY, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 3e. Organic broken specular ripple arcs
      for (const rp of ripples) {
        const t = clamp((now - rp.bornAt) / rp.duration, 0, 1);
        const eased = 1 - Math.pow(1 - t, 2.7);
        const radius = Math.max(6, rp.maxRadius * eased);
        const fade = Math.pow(1 - t, 1.5);
        const driftPhase = rp.phase + t * 0.45;

        if (rp.isEcho) {
          drawOrganicWaterArcs(
            ctx,
            rp.x,
            rp.y,
            radius,
            radius * ELLIPSE_Y_RATIO,
            0.28 * fade,
            1.05,
            '244, 198, 126',
            driftPhase,
            3
          );
          rp.prevRadius = radius;
          continue;
        }

        drawOrganicWaterArcs(
          ctx,
          rp.x,
          rp.y,
          radius,
          radius * ELLIPSE_Y_RATIO,
          0.38 * fade,
          1.25,
          '218, 242, 255',
          driftPhase,
          4
        );

        if (radius > 24) {
          drawOrganicWaterArcs(
            ctx,
            rp.x,
            rp.y,
            radius * 0.78,
            radius * 0.78 * ELLIPSE_Y_RATIO,
            0.24 * fade,
            0.95,
            '165, 220, 229',
            driftPhase + 0.9,
            3
          );
        }

        if (radius > 54) {
          drawOrganicWaterArcs(
            ctx,
            rp.x,
            rp.y,
            radius * 0.56,
            radius * 0.56 * ELLIPSE_Y_RATIO,
            0.14 * fade,
            0.8,
            '255, 236, 198',
            driftPhase + 1.8,
            3
          );
        }

        rp.prevRadius = radius;
      }

      for (const echo of pendingEchoes) {
        spawnRipple(echo.x, echo.y, false, true);
      }

      // 3f. The Floating Golden Maple Leaf clamped safely inside visible puddle bounds
      const leafScale = clamp(Math.min(viewW, viewH) / 760, 0.82, 1.32);
      const leafMarginX = Math.round(74 * leafScale);
      const leafMarginBottom = Math.round(52 * leafScale);

      const leafBaseU = isMobilePlate ? 0.56 : 0.565;
      const leafBaseV = isMobilePlate ? 0.815 : 0.815;
      const rawLeafX = rect.x + leafBaseU * rect.w;
      const rawLeafY = rect.y + leafBaseV * rect.h;

      const leafAnchorX = clamp(
        rawLeafX,
        leafMarginX,
        Math.max(leafMarginX, viewW - leafMarginX)
      );
      const shoreAtLeaf = shorelineYAtX(shore, leafAnchorX);
      const minLeafY = Math.min(viewH - leafMarginBottom, shoreAtLeaf + 44 * leafScale);
      const maxLeafY = Math.max(minLeafY, viewH - leafMarginBottom);
      const leafAnchorY = clamp(rawLeafY, minLeafY, maxLeafY);

      if (!reducedMotion) {
        for (const rp of ripples) {
          if (rp.isEcho || rp.nudgedLeaf) continue;
          const t = (now - rp.bornAt) / rp.duration;
          const eased = 1 - Math.pow(1 - t, 2.7);
          const radius = rp.maxRadius * eased;
          const dx = leafAnchorX + leafPhysics.ox - rp.x;
          const dy = (leafAnchorY + leafPhysics.oy - rp.y) / ELLIPSE_Y_RATIO;
          const dist = Math.hypot(dx, dy);
          if (Math.abs(dist - radius) < 22 && dist > 4) {
            rp.nudgedLeaf = true;
            const strength = Math.max(0.25, 1 - t) * 24;
            leafPhysics.vx += (dx / dist) * strength;
            leafPhysics.vy += (dy / dist) * strength * ELLIPSE_Y_RATIO;
            leafPhysics.vRot += (dx >= 0 ? 1 : -1) * 0.5 * (1 - t);
          }
        }

        // Single-consume wake impulse per pointer move (frame-rate independent on 60Hz & 144Hz!)
        if (cursor.pendingLeafPush) {
          cursor.pendingLeafPush = false;
          const dx = leafAnchorX + leafPhysics.ox - cursor.x;
          const dy = (leafAnchorY + leafPhysics.oy - cursor.y) / ELLIPSE_Y_RATIO;
          const dist = Math.hypot(dx, dy);
          if (dist < 82 && dist > 6) {
            const speed = Math.min(34, Math.hypot(cursor.vx, cursor.vy));
            const push = (1 - dist / 82) * speed * 0.65;
            leafPhysics.vx += (dx / dist) * push;
            leafPhysics.vy += (dy / dist) * push * ELLIPSE_Y_RATIO;
            leafPhysics.vRot += clamp(cursor.vx * 0.012, -0.18, 0.18);
          }
        }

        const springK = 2.6;
        const damping = 3.2;
        leafPhysics.vx += (-leafPhysics.ox * springK - leafPhysics.vx * damping) * dt;
        leafPhysics.vy += (-leafPhysics.oy * springK - leafPhysics.vy * damping) * dt;
        leafPhysics.vRot += (-leafPhysics.rotOffset * 2.2 - leafPhysics.vRot * 2.8) * dt;
        leafPhysics.ox = clamp(leafPhysics.ox + leafPhysics.vx * dt, -26, 26);
        leafPhysics.oy = clamp(leafPhysics.oy + leafPhysics.vy * dt, -14, 14);
        leafPhysics.rotOffset = clamp(leafPhysics.rotOffset + leafPhysics.vRot * dt, -0.45, 0.45);
      }

      const idleDx = reducedMotion ? 0 : Math.sin(timeSec * 0.36) * 5.5;
      const idleDy = reducedMotion ? 0 : Math.cos(timeSec * 0.28) * 2.2;
      const idleRot = reducedMotion ? -0.32 : -0.32 + Math.sin(timeSec * 0.24) * 0.14;

      drawMapleLeaf(
        ctx,
        leafAnchorX + idleDx + leafPhysics.ox,
        leafAnchorY + idleDy + leafPhysics.oy,
        leafScale,
        idleRot + leafPhysics.rotOffset,
        timeSec,
        reducedMotion
      );

      ctx.restore(); // End puddle clip

      // 4. Custom dual-world cinema cursor (desktop fine pointer only)
      if (hasFinePointer && cursor.opacity > 0.01) {
        drawCinemaCursor(
          ctx,
          cursor.x,
          cursor.y,
          cursor.ringX,
          cursor.ringY,
          cursor.opacity,
          cursor.waterBlend,
          cursor.pressAmt,
          timeSec,
          reducedMotion
        );
      }

      ctx.restore(); // End DPR transform

      const cursorAnimating =
        hasFinePointer &&
        (Math.abs(cursor.opacity - targetOpacity) > 0.01 ||
          Math.abs(cursor.waterBlend - targetWaterBlend) > 0.01 ||
          Math.abs(cursor.pressAmt - targetPress) > 0.01 ||
          Math.hypot(cursor.x - cursor.ringX, cursor.y - cursor.ringY) > 0.3);

      if (
        !reducedMotion ||
        ripples.length > 0 ||
        wakePoints.length > 0 ||
        waterSparks.length > 0 ||
        starDotFlashUntil > now ||
        cursorAnimating
      ) {
        scheduleFrame();
      }
    }

    scheduleFrame();

    return () => {
      disposed = true;
      stopLoop();
      canvas.style.cursor = '';
      window.removeEventListener('resize', resize);
      reducedMotionMq.removeEventListener('change', onMotionPrefChange);
      finePointerMq.removeEventListener('change', onFinePointerChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', resetPointerState);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerleave', resetPointerState);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('keydown', handleCanvasKeyDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      for (const id of delayedTimers) {
        window.clearTimeout(id);
      }
      delayedTimers.clear();
      spawnAtRef.current = null;
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      tabIndex={0}
      role="button"
      aria-label="雨后神社庭院与星空倒影水面。点击水面或按空格键荡开涟漪，短暂映出白昼天空。"
      className="fixed inset-0 block h-full w-full touch-none focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#e8ad55]/75"
    />
  );
});
