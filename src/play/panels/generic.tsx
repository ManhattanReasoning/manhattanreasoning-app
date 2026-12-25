// The generic panel for each channel kind, used for any view this page
// doesn't know: a hex dump for a region, a counter for a fifo out, a form with
// one control per field for an input. They work from the descriptor alone, so
// a new view never leaves a channel blank.
import { useEffect, useState, type FormEvent } from "react";
import type { FifoChannel, InputChannel, InputField, RegionChannel } from "../channels";
import { FifoOutput, RegionOutput, type PlayClient } from "../client";
import type { FifoTally } from "../frames";
import type { PanelProps } from "./types";

/** Re-render when a channel's output changes, at most a few times a second. */
function useOutputVersion(client: PlayClient | null, channelId: number, everyMs = 250): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!client) return;
    let timer: number | null = null;
    const off = client.subscribe(channelId, () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        setVersion((v) => v + 1);
      }, everyMs);
    });
    return () => {
      off();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [client, channelId, everyMs]);
  return version;
}

function PanelHead({ name, kind, view }: { name: string; kind: string; view: string | null }) {
  return (
    <p className="play-panel-head">
      <span className="play-panel-name">{name}</span>{" "}
      <span className="play-panel-kind">
        {kind}
        {view ? ` · ${view}` : ""}
      </span>
    </p>
  );
}

// ── region: hex dump ────────────────────────────────────────────────────────

export const HEX_DUMP_BYTES = 256;

/** `0000  48 65 6c 6c 6f ...  |Hello...|`, 16 bytes a line. */
export function hexDump(bytes: Uint8Array, limit = HEX_DUMP_BYTES): string[] {
  const lines: string[] = [];
  const n = Math.min(bytes.length, limit);
  for (let at = 0; at < n; at += 16) {
    const row = bytes.subarray(at, Math.min(at + 16, n));
    const hex = [...row].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const text = [...row].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${at.toString(16).padStart(4, "0")}  ${hex.padEnd(47)}  |${text}|`);
  }
  return lines;
}

export function HexDumpView({ channel, data, seq }: { channel: RegionChannel; data: Uint8Array | null; seq: number }) {
  const shown = Math.min(channel.bytes, HEX_DUMP_BYTES);
  return (
    <section className="play-panel" aria-label={`Region ${channel.name}`}>
      <PanelHead name={channel.name} kind="region" view={channel.view} />
      {data && seq >= 0 ? (
        <>
          <pre className="play-hex">{hexDump(data).join("\n")}</pre>
          <p className="play-panel-foot">
            {shown < channel.bytes ? `The first ${shown} of ${channel.bytes} bytes` : `${channel.bytes} bytes`}, update {seq}
          </p>
        </>
      ) : (
        <p className="play-panel-foot">Waiting for its first {channel.bytes} bytes…</p>
      )}
    </section>
  );
}

export function HexDumpPanel({ channel, client }: PanelProps<RegionChannel>) {
  useOutputVersion(client, channel.id);
  const out = client?.output(channel.id);
  const buf = out instanceof RegionOutput ? out.buffer : null;
  return <HexDumpView channel={channel} data={buf ? buf.data : null} seq={buf ? buf.seq : -1} />;
}

// ── fifo: counter ───────────────────────────────────────────────────────────

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function FifoView({ channel, tally }: { channel: FifoChannel; tally: Pick<FifoTally, "chunks" | "bytes" | "gaps" | "overflows" | "latest"> | null }) {
  if (channel.direction === "in") {
    return (
      <section className="play-panel" aria-label={`Queue ${channel.name}`}>
        <PanelHead name={channel.name} kind="fifo in" view={channel.view} />
        <p className="play-panel-foot">A queue into the design. This page can't send to it yet.</p>
      </section>
    );
  }
  const t = tally ?? { chunks: 0, bytes: 0, gaps: 0, overflows: 0, latest: new Uint8Array(0) };
  return (
    <section className="play-panel" aria-label={`Queue ${channel.name}`}>
      <PanelHead name={channel.name} kind="fifo out" view={channel.view} />
      <p className="play-fifo">
        <span>{formatBytes(t.bytes)}</span> <span className="dim">in {t.chunks === 1 ? "1 chunk" : `${t.chunks} chunks`}</span>
        {t.gaps > 0 ? <span className="dim"> · {t.gaps === 1 ? "1 gap" : `${t.gaps} gaps`}</span> : null}
        {t.overflows > 0 ? <span className="dim"> · the design's queue was full {t.overflows === 1 ? "once" : `${t.overflows} times`}</span> : null}
      </p>
      {t.latest.length > 0 ? <pre className="play-hex">{hexDump(t.latest).join("\n")}</pre> : null}
      <p className="play-panel-foot">{t.chunks === 0 ? "Nothing yet since you joined." : "The latest bytes, since you joined."}</p>
    </section>
  );
}

export function FifoPanel({ channel, client }: PanelProps<FifoChannel>) {
  useOutputVersion(client, channel.id);
  const out = client?.output(channel.id);
  return <FifoView channel={channel} tally={out instanceof FifoOutput ? out.tally : null} />;
}

// ── input: a form ───────────────────────────────────────────────────────────

const isOnOff = (f: InputField) => (f.control === "toggle" || f.control === "down") && f.max - f.min === 1;

export const defaultValues = (c: InputChannel): Record<string, number> =>
  Object.fromEntries(c.fields.map((f) => [f.name, f.default]));

function FieldControl({
  htmlId,
  field,
  value,
  disabled,
  onChange,
  onPress,
}: {
  htmlId: string;
  field: InputField;
  value: number;
  disabled: boolean;
  onChange: (v: number) => void;
  onPress: () => void;
}) {
  const id = htmlId;
  if (field.control === "button") {
    return (
      <button type="button" className="btn btn-on-dark" disabled={disabled} onClick={onPress}>
        {field.name}
      </button>
    );
  }
  let control;
  if (field.control === "select" && field.options && field.options.length > 0) {
    control = (
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
        {field.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (isOnOff(field)) {
    control = (
      <input id={id} type="checkbox" checked={value === field.max} disabled={disabled} onChange={(e) => onChange(e.target.checked ? field.max : field.min)} />
    );
  } else if (field.control === "slider") {
    control = (
      <>
        <input id={id} type="range" min={field.min} max={field.max} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
        <span className="play-field-value">{value}</span>
      </>
    );
  } else {
    control = (
      <input id={id} type="number" min={field.min} max={field.max} step={1} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
    );
  }
  return (
    <label className="play-field" htmlFor={id}>
      <span>{field.name}</span>
      {control}
      <span className="dim">
        {field.min}–{field.max}
      </span>
    </label>
  );
}

export function InputFormView({
  channel,
  values,
  playable,
  onChange,
  onSend,
}: {
  channel: InputChannel;
  values: Record<string, number>;
  playable: boolean;
  onChange: (name: string, v: number) => void;
  onSend: (values: Record<string, number>) => void;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSend(values);
  };
  return (
    <section className="play-panel" aria-label={`Input ${channel.name}`}>
      <PanelHead name={channel.name} kind="input" view={channel.view} />
      <form className="play-form" onSubmit={submit}>
        {channel.fields.map((f) => (
          <FieldControl
            key={f.name}
            htmlId={`ch${channel.id}-${f.name}`}
            field={f}
            value={values[f.name] ?? f.default}
            disabled={!playable}
            onChange={(v) => onChange(f.name, v)}
            onPress={() => onSend({ ...values, [f.name]: f.max })}
          />
        ))}
        {channel.fields.some((f) => f.control !== "button") ? (
          <button type="submit" className="btn btn-on-dark" disabled={!playable}>
            Send
          </button>
        ) : null}
      </form>
      {!playable ? <p className="play-panel-foot">Playing is off, so these can't be sent.</p> : null}
    </section>
  );
}

export function InputFormPanel({ channel, client, playable }: PanelProps<InputChannel>) {
  const [values, setValues] = useState(() => defaultValues(channel));
  return (
    <InputFormView
      channel={channel}
      values={values}
      playable={playable}
      onChange={(name, v) => setValues((prev) => ({ ...prev, [name]: v }))}
      onSend={(v) => client?.input(channel.id, v)}
    />
  );
}
