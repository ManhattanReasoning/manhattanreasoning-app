// A `region` with view `image` (format rgb332): the picture on a canvas,
// scaled up with nearest neighbour. When it carries a `keys` input, clicking
// it captures the keyboard.
import { useEffect, useRef } from "react";
import type { RegionChannel } from "../channels";
import { RegionOutput } from "../client";
import { toRgba, type RegionBuffer } from "../frames";
import { keyCaptureHandlers } from "./keyboard";
import type { PanelProps } from "./types";

/** How much bigger than the design's own pixels the picture may be drawn. */
const MAX_SCALE = 5;

type Image = RegionChannel & { width: number; height: number };

function paint(canvas: HTMLCanvasElement, c: Image, buf: RegionBuffer, cache: { img: ImageData | null }) {
  if (canvas.width !== c.width || canvas.height !== c.height) {
    canvas.width = c.width;
    canvas.height = c.height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!cache.img || cache.img.width !== c.width || cache.img.height !== c.height) {
    cache.img = ctx.createImageData(c.width, c.height);
  }
  // Pixels are the region's first width * height bytes, row-major.
  toRgba(buf.data.subarray(0, c.width * c.height), new Uint32Array(cache.img.data.buffer));
  ctx.putImageData(cache.img, 0, 0);
}

export function ImagePanel({ channel, client, keys, onFocusChange }: PanelProps<RegionChannel>) {
  const c = channel as Image;
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!client) return;
    const cache = { img: null as ImageData | null };
    let raf = 0;
    const draw = () => {
      raf = 0;
      const out = client.output(c.id);
      if (ref.current && out instanceof RegionOutput && out.buffer.seq >= 0) paint(ref.current, c, out.buffer, cache);
    };
    draw(); // a picture kept from before a reconnect
    const off = client.subscribe(c.id, () => {
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [client, c]);

  const capture = keyCaptureHandlers(client, keys, onFocusChange);
  return (
    <div className="play-frame" style={{ maxWidth: `${c.width * MAX_SCALE}px`, aspectRatio: `${c.width} / ${c.height}` }}>
      <canvas
        ref={ref}
        className="play-canvas"
        width={c.width}
        height={c.height}
        aria-label={keys !== null ? "The game. Click, then use your keyboard to play." : `The picture "${c.name}".`}
        {...capture}
      />
    </div>
  );
}
