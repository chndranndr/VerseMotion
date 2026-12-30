export type ArtworkSize = '1024x1024' | '1536x1024' | '1024x1536';
export interface OpenAIArtworkReview {
  readonly provider:'OpenAI';
  readonly endpoint:'https://api.openai.com/v1/images/generations';
  readonly model:string;
  readonly prompt:string;
  readonly size:ArtworkSize;
  readonly outputFormat:'png';
  readonly quality:'low';
  readonly count:1;
  readonly mayCharge:true;
  readonly cancellationMayStillCharge:true;
}
export function prepareOpenAIArtwork(input:{model:string;prompt:string;size:ArtworkSize}):OpenAIArtworkReview;
export function requestOpenAIArtwork(review:OpenAIArtworkReview, options:{
  apiKey:string;
  confirmExternalTransferAndPossibleCharges:true;
  signal:AbortSignal;
  /** Trusted server test-only injection; never take this from a client. */
  fetchImpl?:typeof fetch;
}):Promise<{bytes:Uint8Array;mimeType:'image/png';width:number;height:number}>;
