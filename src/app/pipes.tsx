"use client";

import { useEffect, useRef } from "react";

// Canvas take on pipes-rs (https://github.com/lhvy/pipes-rs), itself based on pipes.sh.
// A pipe walks a grid, may turn after each cell, and is gone once it leaves the screen.
//
// Unlike the original, the screen never clears. Pipes are also erased from their tail, and how
// fast balances the screen around a drifting target coverage. The target is normally distributed
// over time: mostly near the mean, about 0.1% of the time almost empty, 0.1% almost full.
const COVERAGE_MEAN = 0.45;
const COVERAGE_DEVIATION = 0.15;
const COVERAGE_MAX = 0.95;
const DRIFT_SECONDS = 90; // how long the target takes to wander off to an unrelated value
const BALANCE = 12; // how hard erasing reacts to being off target
const MAX_ERASE_RATE = 4; // times the growing speed
const MIN_LENGTH = 4; // cells a growing pipe always keeps

const TURN_CHANCE = 0.15;
const CELL = 24; // CSS pixels
const CELLS_PER_SECOND = 40;
const CELLS_PER_PIPE = 400;
const MAX_PIPES = 16;
const HUE_SHIFT = 1.5; // degrees per cell
const PIPE_WIDTH = 0.36; // of a cell
const GAP_WIDTH = 0.72; // of a cell; background either side of a pipe where it crosses another

const OVERRUN = 2; // device pixels

type Direction = readonly [dx: number, dy: number];
const DIRECTIONS: readonly Direction[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/** The part of a pipe inside one cell. */
interface Segment {
  x: number;
  y: number;
  /** Directions (indexes) the pipe enters and leaves the cell by. */
  from: number;
  to: number;
  hue: number;
  /** When the pipe entered the cell, on the clock. */
  born: number;
}

interface Pipe {
  /** The segment being drawn, or null once the pipe has left the screen. */
  head: Segment | null;
  /** Finished segments, oldest first. */
  trail: Segment[];
}

const randomInt = (max: number) => Math.floor(Math.random() * max);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Standard normal random number (Box-Muller). */
const randomNormal = () =>
  Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

function maybeTurn(direction: number): number {
  if (Math.random() >= TURN_CHANCE) return direction;
  return (direction + (Math.random() < 0.5 ? 1 : 3)) % 4;
}

function startPipes(canvas: HTMLCanvasElement, still: boolean): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const styles = getComputedStyle(canvas);
  const background = styles.getPropertyValue("--bg");
  const pipeTone = styles.getPropertyValue("--pipe-tone");

  // Whole device pixels, and even ones for widths, so cells join without a visible seam.
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const toEven = (pixels: number) => Math.round(pixels / 2) * 2;
  const cell = toEven(CELL * ratio);
  const pipeWidth = toEven(cell * PIPE_WIDTH);
  const gapWidth = toEven(cell * GAP_WIDTH);
  canvas.width = Math.round(canvas.clientWidth * ratio);
  canvas.height = Math.round(canvas.clientHeight * ratio);
  const columns = Math.max(1, Math.ceil(canvas.width / cell));
  const rows = Math.max(1, Math.ceil(canvas.height / cell));
  const left = Math.floor((canvas.width - columns * cell) / 2);
  const top = Math.floor((canvas.height - rows * cell) / 2);

  const cellCount = columns * rows;
  const maxPipes = clamp(Math.round(cellCount / CELLS_PER_PIPE), 2, MAX_PIPES);
  /** Finished segments in each cell, bottom to top. */
  const cells: Segment[][] = Array.from({ length: cellCount }, () => []);
  const changed = new Set<number>();
  let covered = 0;
  let pipes: Pipe[] = [];

  // Both count in cells grown. A segment is erased by `erased` the way `clock` drew it.
  let clock = 0;
  let erased = 0;
  let drift = 0; // standard deviations the target is from the mean

  const createHead = (): Segment => {
    const direction = randomInt(4);
    const [dx, dy] = DIRECTIONS[direction];
    return {
      x: dx === 0 ? randomInt(columns) : dx > 0 ? 0 : columns - 1,
      y: dy === 0 ? randomInt(rows) : dy > 0 ? 0 : rows - 1,
      from: direction,
      to: direction,
      hue: Math.random() * 360,
      born: clock,
    };
  };

  const nextHead = ({ x, y, to, hue, born }: Segment): Segment | null => {
    const nextX = x + DIRECTIONS[to][0];
    const nextY = y + DIRECTIONS[to][1];
    if (nextX < 0 || nextY < 0 || nextX >= columns || nextY >= rows) return null;
    return {
      x: nextX,
      y: nextY,
      from: to,
      to: maybeTurn(to),
      hue: (hue + HUE_SHIFT) % 360,
      born: born + 1,
    };
  };

  /**
   * Draws what is there of a segment: from where it is erased to where it has grown.
   * Ends on a cell edge run past it and are clipped there, on whole pixels: a curve that ends
   * at the edge itself leaves a faint seam.
   */
  const drawSegment = (segment: Segment) => {
    const start = clamp(erased - segment.born, 0, 1);
    const end = clamp(clock - segment.born, 0, 1);
    const [fx, fy] = DIRECTIONS[segment.from];
    const [tx, ty] = DIRECTIONS[segment.to];
    const half = cell / 2;
    const entryX = left + segment.x * cell + half - fx * half;
    const entryY = top + segment.y * cell + half - fy * half;
    let tipX = entryX + fx * cell * end;
    let tipY = entryY + fy * cell * end;

    ctx.save();
    ctx.beginPath();
    ctx.rect(left + segment.x * cell, top + segment.y * cell, cell, cell);
    ctx.clip();

    ctx.beginPath();
    if (start === 0) ctx.moveTo(entryX - fx * OVERRUN, entryY - fy * OVERRUN);
    if (segment.from === segment.to) {
      ctx.lineTo(entryX + fx * cell * start, entryY + fy * cell * start);
      ctx.lineTo(tipX, tipY);
    } else {
      const quarter = ((fx * ty - fy * tx) * Math.PI) / 2; // clockwise if positive
      const centerX = entryX + tx * half;
      const centerY = entryY + ty * half;
      const entryAngle = Math.atan2(-ty, -tx);
      const tipAngle = entryAngle + quarter * end;
      ctx.arc(centerX, centerY, half, entryAngle + quarter * start, tipAngle, quarter < 0);
      tipX = centerX + Math.cos(tipAngle) * half;
      tipY = centerY + Math.sin(tipAngle) * half;
    }
    if (end === 1) ctx.lineTo(tipX + tx * OVERRUN, tipY + ty * OVERRUN);
    const color = `oklch(${pipeTone} ${segment.hue})`;
    ctx.lineWidth = gapWidth;
    ctx.strokeStyle = background;
    ctx.stroke();
    ctx.lineWidth = pipeWidth;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();

    if (end < 1) {
      ctx.beginPath();
      ctx.arc(tipX, tipY, pipeWidth / 2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  };

  const grow = (pipe: Pipe) => {
    while (pipe.head && clock - pipe.head.born >= 1) {
      const index = pipe.head.y * columns + pipe.head.x;
      if (cells[index].length === 0) covered++;
      cells[index].push(pipe.head);
      changed.add(index);
      pipe.trail.push(pipe.head);
      pipe.head = nextHead(pipe.head);
    }
  };

  const erase = (pipe: Pipe) => {
    while (pipe.trail.length > 0 && pipe.trail[0].born < erased) {
      const segment = pipe.trail[0];
      const index = segment.y * columns + segment.x;
      changed.add(index);
      if (segment.born + 1 > erased) break; // partly erased, so still there
      pipe.trail.shift();
      cells[index].splice(cells[index].indexOf(segment), 1);
      if (cells[index].length === 0) covered--;
    }
  };

  const advance = (seconds: number) => {
    // Ornstein-Uhlenbeck process: random, pulled back to 0, and normally distributed over time.
    const keep = Math.exp(-seconds / DRIFT_SECONDS);
    drift = drift * keep + Math.sqrt(1 - keep * keep) * randomNormal();
    const target = clamp(COVERAGE_MEAN + COVERAGE_DEVIATION * drift, 0, COVERAGE_MAX);
    const excess = covered / cellCount - target;

    const growth = seconds * CELLS_PER_SECOND;
    clock += growth;
    const eraseRate = clamp(1 + excess * BALANCE, 0, MAX_ERASE_RATE);
    erased = Math.max(erased, Math.min(erased + growth * eraseRate, clock - MIN_LENGTH));

    pipes.forEach(grow);
    pipes.forEach(erase);
    pipes = pipes.filter((pipe) => pipe.head || pipe.trail.length > 0);
    if (excess < 0) {
      const growing = pipes.filter((pipe) => pipe.head).length;
      for (let i = growing; i < maxPipes; i++) pipes.push({ head: createHead(), trail: [] });
    }

    for (const index of changed) {
      const x = index % columns;
      const y = (index - x) / columns;
      ctx.clearRect(left + x * cell, top + y * cell, cell, cell);
      cells[index].forEach(drawSegment);
    }
    changed.clear();
    for (const { head } of pipes) if (head) drawSegment(head);
  };

  if (still) {
    for (let i = 0; i < 200; i++) advance(0.1);
    return () => {};
  }

  let frame = 0;
  let last = performance.now();
  const render = (now: number) => {
    advance(clamp((now - last) / 1000, 0, 0.1)); // no jump after a hidden tab
    last = now;
    frame = requestAnimationFrame(render);
  };
  frame = requestAnimationFrame(render);
  return () => cancelAnimationFrame(frame);
}

export function Pipes() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const lightScheme = window.matchMedia("(prefers-color-scheme: light)");
    let stop = () => {};
    let resizeTimer = 0;

    const restart = () => {
      stop();
      stop = startPipes(canvas, reducedMotion.matches);
    };
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(restart, 150);
    };

    restart();
    window.addEventListener("resize", onResize);
    reducedMotion.addEventListener("change", restart);
    lightScheme.addEventListener("change", restart);
    return () => {
      stop();
      window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      reducedMotion.removeEventListener("change", restart);
      lightScheme.removeEventListener("change", restart);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Colorful pipes growing across the screen"
      className="fixed inset-0 h-full w-full"
    />
  );
}
