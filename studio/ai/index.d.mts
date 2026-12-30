/** Deliberately structural: works with the editor's validated Project type. */
export interface ProjectInput {
  readonly schemaVersion: 1;
  readonly durationUs: number;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly scenes: readonly {
    readonly id: string;
    readonly startUs: number;
    readonly endUs: number;
    readonly layers: readonly { readonly id: string; readonly type: string }[];
  }[];
}
export type Property = "opacity" | "color" | "x" | "y" | "fontSize" | "gain";
export type Value = number | string;
export interface EditScope<T extends ProjectInput> {
  project: T;
  revision: number;
  sceneId: string;
  layerIds: readonly string[];
}
export interface Change {
  layerId: string;
  property: Property;
  value: Value;
}
export interface Proposal {
  baseRevision: number;
  sceneId: string;
  changes: Change[];
}
export type PropertySpec = {
  property: Exclude<Property, "color">;
  current: number;
  kind: "number";
  min: number;
  max: number;
} | {
  property: "color";
  current: string;
  kind: "color";
};
export interface ProposalContext {
  readonly prompt: string;
  readonly baseRevision: number;
  readonly sceneId: string;
  readonly timing: { readonly startUs: number; readonly endUs: number };
  readonly layers: readonly {
    readonly id: string;
    readonly type: "bass-pulse" | "waveform" | "lyrics";
    readonly properties: readonly Readonly<PropertySpec>[];
  }[];
}
export interface DiffEntry {
  readonly layerId: string;
  readonly property: Property;
  readonly before: Value;
  readonly after: Value;
}
export interface Transaction<T extends ProjectInput> {
  project: T;
  revision: number;
  diff: DiffEntry[];
}
export type Provider = (context: ProposalContext, options: {signal: AbortSignal}) => Promise<unknown> | unknown;
export class ProposalError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}
export function buildProposalContext<T extends ProjectInput>(args: EditScope<T> & {prompt: string}): ProposalContext;
export function localDemoProvider(context: ProposalContext, options?: {signal?: AbortSignal}): Promise<Proposal>;
export function requestProposal<T extends ProjectInput>(args: EditScope<T> & {
  prompt: string;
  provider?: Provider;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<Proposal>;
export function previewProposal<T extends ProjectInput>(args: EditScope<T> & {proposal: unknown}): Transaction<T>;
export function applyProposal<T extends ProjectInput>(args: EditScope<T> & {proposal: unknown}): Transaction<T> & {undoToken: object};
export function undoProposal<T extends ProjectInput>(args: {project:T; revision:number; undoToken:object}): {project:T; revision:number};
export function formatDiff(diff: readonly DiffEntry[]): string[];
