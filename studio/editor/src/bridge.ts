import type { Project } from "./model.ts";
import type { Proposal, ProposalContext } from "../../ai/index.mjs";
export interface DocumentHandle {
  documentId: string;
  project: Project;
  missingAssetIds: string[];
  diagnostics?: string[];
}
/** Files come only from the browser's local file picker. Host applies its own size/type/path limits. */
export interface NewProjectRequest {
  title: string;
  canvas: { width: number; height: number; fps: 30 };
  image?: File;
  audio?: File;
  video?: File;
  lrc?: File;
}
interface SaveResult {
  revision: number;
  warning?: string;
}

export function saveNotice(result: SaveResult, revision: number) {
  if (result.revision !== revision)
    throw Error("Save did not acknowledge this revision.");
  return result.warning || "Project saved.";
}

export interface Snapshot {
  documentId: string;
  project: Project;
  revision: number;
}
export interface RequestFrame extends Snapshot {
  requestId: number;
  frame: number;
}
export interface TextBound {
  sceneId: string;
  layerId: string;
  cueId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
}
export interface RecoveryStatus {
  state: "none" | "available" | "conflict" | "corrupt";
  title?: string;
  revision?: number;
  updatedAt?: string;
}
export interface ProjectEntry {
  id: string;
  label: string;
  current: boolean;
}
export interface Preview {
  textBounds?: TextBound[];
  requestId: number;
  revision: number;
  frame: number;
  imageUrl: string;
}
export interface JobStatus {
  state: "running" | "done" | "cancelled" | "failed";
  progress: number;
  detail?: string;
  downloadUrl?: string;
}
export interface AIScope extends Snapshot {
  sceneId: string;
  layerIds: string[];
  prompt: string;
}
export interface AIReview {
  reviewId: string;
  expiresAt: number;
  review: {
    provider: "OpenAI";
    endpoint: string;
    model: string;
    context: ProposalContext;
    maxOutputTokens: number;
    mayCharge: true;
    cancellationMayStillCharge: true;
    requestStorage: false;
  };
}
export type ArtSize = "1536x1024" | "1024x1024" | "1024x1536";
export interface ArtScope extends Snapshot {
  sceneId: string; layerId: string; prompt: string; size: ArtSize;
}
export interface ArtTicket {
  reviewId: string; expiresAt: number;
  review: { provider: "OpenAI"; endpoint: string; model: string; prompt: string;
    size: ArtSize; outputFormat: "png"; quality: "low"; count: 1;
    mayCharge: true; cancellationMayStillCharge: true; };
}
export interface ArtCandidate {
  candidateId: string; imageUrl: string; width: number; height: number; expiresAt: number;
}
export interface StudioBridge {
  artCapabilities?(): Promise<{ enabled: boolean; model?: string; provider?: "OpenAI" }>;
  artPrepare?(request: ArtScope): Promise<ArtTicket>;
  artConfirm?(request: ArtScope & { reviewId: string; confirmExternalTransferAndPossibleCharges: true }): Promise<ArtCandidate>;
  artCancel?(request: { reviewId: string }): Promise<unknown>;
  artDiscard?(request: { candidateId: string }): Promise<unknown>;
  artAccept?(request: ArtScope & { candidateId: string }): Promise<{project: Project; assetId: string}>;
  aiCapabilities?(): Promise<{ enabled: boolean; model?: string; provider?: "OpenAI" }>;
  aiPrepare?(request: AIScope): Promise<AIReview>;
  aiConfirm?(request: AIScope & { reviewId: string; confirmExternalTransferAndPossibleCharges: true }): Promise<{ proposal: Proposal }>;
  aiCancel?(request: { reviewId: string }): Promise<unknown>;
  version: 1;
  listProjects?(): Promise<{ projects: ProjectEntry[] }>;
  openProject?(req: {
    documentId: string;
    projectId: string;
  }): Promise<DocumentHandle>;
  recoveryStatus?(req: { documentId: string }): Promise<RecoveryStatus>;
  saveRecovery?(req: Snapshot): Promise<{ revision: number }>;
  recover?(req: {
    documentId: string;
  }): Promise<{
    project: Project;
    revision: number;
    missingAssetIds: string[];
  }>;
  discardRecovery?(req: {
    documentId: string;
    ownedRevision?: number;
  }): Promise<unknown>;
  open(): Promise<DocumentHandle | null>;
  newProject?(request: NewProjectRequest): Promise<DocumentHandle | null>;
  frame(request: RequestFrame): Promise<Preview>;
  save(request: Snapshot): Promise<SaveResult>;
  relink(
    request: Snapshot & { assetId: string },
  ): Promise<DocumentHandle | null>;
  importLrc(
    request: Snapshot & { layerId: string; text: string },
  ): Promise<{ project: Project; diagnostics: string[] }>;
  export(
    request: Snapshot & { startFrame: number; endFrame: number },
  ): Promise<{ jobId: string } | null>;
  exportStatus(request: { jobId: string }): Promise<JobStatus>;
  cancelExport(request: { jobId: string }): Promise<void>;
  audio?(request: {
    documentId: string;
    assetId: string;
    assetPath?: string;
  }): Promise<{ url: string; peaks?: number[]; peaksJobId?: string }>;
  audioPeaks?(request: { documentId: string; jobId: string }): Promise<{
    state: "running" | "done" | "failed";
    peaks?: number[];
    detail?: string;
  }>;
}
declare global {
  interface Window {
    verseMotionBridge?: StudioBridge;
  }
}
/** Trusted local host injects the adapter before mount. Do not probe the network. */
export const getBridge = () =>
  window.verseMotionBridge?.version === 1
    ? window.verseMotionBridge
    : undefined;
export function frameMatches(
  expected: Pick<RequestFrame, "requestId" | "revision" | "frame">,
  actual: Preview,
) {
  return (
    expected.requestId === actual.requestId &&
    expected.revision === actual.revision &&
    expected.frame === actual.frame
  );
}
