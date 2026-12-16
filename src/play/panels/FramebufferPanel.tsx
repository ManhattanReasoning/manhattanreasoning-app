// A `framebuffer` channel: the design's picture on a canvas, scaled up with
// nearest neighbour. When it carries the link's keyboard, clicking it captures keys.
import { useEffect, useRef } from "react";
import type { FramebufferChannel } from "../channels";
import { FramebufferOutput } from "../client";
import { toRgba, type Framebuffer } from "../frames";
import { keyCaptureHandlers } from "./keyboard";
import type { PanelProps } from "./types";

/** How much bigger than the design's own pixels the picture may be drawn. */
const MAX_SCALE = 5;

function paint(canvas: HTMLCanvasElement, fb: Framebuffer, cache: { img: ImageData | null }) {
  const { width, height } = fb.geometry;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!cache.img || cache.img.width !== width || cache.img.height !== height) {
    cache.img = ctx.createImageData(width, height);
  }
  toRgba(fb.pixels, new Uint32Array(cache.img.data.buffer));
  ctx.putImageData(cache.img, 0, 0);
}

export function FramebufferPanel({ channel, client, keys, onFocusChange }: PanelProps<FramebufferChannel>) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!client) return;
    const cache = { img: null as ImageData | null };
    let raf = 0;
    const draw = () => {
      raf = 0;
      const out = client.output(channel.id);
      if (ref.current && out instanceof FramebufferOutput && out.framebuffer.seq >= 0) {
        paint(ref.current, out.framebuffer, cache);
      }
    };
    draw(); // a picture kept from before a reconnect
    const off = client.subscribe(channel.id, () => {
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [client, channel]);

  const capture = keyCaptureHandlers(client, keys, onFocusChange);
  return (
    <div
      className="play-frame"
      style={{ maxWidth: `${channel.width * MAX_SCALE}px`, aspectRatio: `${channel.width} / ${channel.height}` }}
    >
      <canvas
        ref={ref}
        className="play-canvas"
        width={channel.width}
        height={channel.height}
        aria-label={keys ? "The game. Click, then use your keyboard to play." : "The game's picture."}
        {...capture}
      />
    </div>
  );
}
