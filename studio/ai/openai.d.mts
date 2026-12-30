import type {EditScope, ProjectInput, ProposalContext, Provider} from "./index.mjs";

export interface OpenAIProposalReview {
  readonly provider: "OpenAI";
  readonly endpoint: "https://api.openai.com/v1/responses";
  readonly model: string;
  readonly context: ProposalContext;
  readonly maxOutputTokens: 2048;
  readonly mayCharge: true;
  readonly cancellationMayStillCharge: true;
  readonly requestStorage: false;
}

export function prepareOpenAIProposal<T extends ProjectInput>(args: EditScope<T> & {
  prompt: string;
  model: string;
}): OpenAIProposalReview;

export function approveOpenAIProvider(review: OpenAIProposalReview, options: {
  apiKey: string;
  confirmExternalTransferAndPossibleCharges: true;
  /** Test-only transport injection; do not expose to the renderer. */
  fetchImpl?: typeof fetch;
}): Provider;
