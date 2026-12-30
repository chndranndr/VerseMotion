# Artwork transport (server only)

[Artwork](artwork.mjs) uses a **separate** consent from a scene-edit proposal.
Its [typed interface](artwork.d.mts) is for trusted bridge code, not the editor.
The default editor, offline project, renderer and export need no OpenAI account.
The transport never reads environment variables or writes files.

1. Select an explicit compatible GPT Image model. Pass only `model`, `prompt`
   (verbatim, up to 2,048 UTF-16 code units) and `size` to `prepareOpenAIArtwork`.
   This is local and makes no request. Show the returned review including the
   literal prompt, recipient, model, dimensions, count 1, low quality, PNG and
   possible API charge. A sent request may still be billed if cancelled, timed
   out or rejected locally. No project data or reference image is attached.
   Anything typed into the prompt, including personal data, will be sent.
2. Keep the original frozen review **on the server**. The bridge binds it to a
   short-lived, single-use approval for the same open document/scene/revision.
   On explicit approval call `requestOpenAIArtwork(review, options)` with
   `confirmExternalTransferAndPossibleCharges: true`, an AbortSignal and the
   server-held credential. Never send the credential or provider error body to
   the editor or logs. Never auto-approve after a document change.
3. One request uses the official [Create image](https://developers.openai.com/api/reference/resources/images/methods/generate)
   endpoint, bearer authorization, no redirects, no retry. The exact JSON fields
   are `model`, `prompt`, `size`, `n:1`, `quality:"low"` and `output_format:"png"`.
   Sizes are 1024×1024, 1536×1024 or 1024×1536. There are no image inputs, edit
   references, tool calls, continuation requests or provider URL downloads. No
   specific price, retention period or live provider compatibility is promised.
4. A 120-second deadline covers headers and body. Base64 JSON and decoded PNG
   bytes are bounded (8 MiB compressed PNG cap); output must contain exactly one
   image with matching dimensions, valid chunk framing and CRCs. Animated PNG
   is excluded. The returned bytes are **not trusted pixels**: the bridge must
   independently fully decode to bounded pixels, validate dimensions again,
   and sanitize before preview or storage. A separate local Accept must place
   the asset in project media using a unique name and apply an undoable edit.
   Generating an image alone must never modify the document.

Offline contract checks (Node 24, synthetic PNG, injected fake fetch only):
`node --test studio/ai/artwork.test.mjs`. These tests do not verify a live
model, billing, local acceptance, undo, saved artwork or renderer/UI behavior.
