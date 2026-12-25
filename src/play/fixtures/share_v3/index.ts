// The contract's examples (contract_examples.json, copied verbatim from the
// server's tests), typed for the tests that use them.
import examples from "./contract_examples.json";

export type ScreenExample = {
  id: number;
  name: string;
  kind: string;
  view: string;
  width: number;
  height: number;
  format: string;
  bytes: number;
  page_bytes: number;
  pages: number;
};

export type KeysExample = {
  id: number;
  name: string;
  kind: string;
  view: string;
  sharing: string;
  fields: { name: string; min: number; max: number; default: number; control: string }[];
};

const [screen, keys] = examples.descriptors as unknown as [ScreenExample, KeysExample];

/** Phase 1's region/image "screen" descriptor. */
export const screenExample: ScreenExample = screen;
/** Phase 1's input/keys "keys" descriptor. */
export const keysExample: KeysExample = keys;
/** What a key press sends. */
export const inputExample = examples.input;
/** What releasing every held key sends. */
export const releaseAllExample = examples.release_all;
