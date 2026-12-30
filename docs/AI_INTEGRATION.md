# Optional AI assistance

The first AI feature edits a selected scene from a prompt. Keep all manual controls usable offline. Image generation is a separate, explicitly invoked operation.

## A scoped edit

A creator selects the opening scene in [First cut](examples/first-cut.versemotion.json) and asks for a softer pulse. The local adapter supplies the permitted properties, current values and revision. An example structured proposal follows.

```json
{
  "baseRevision": 7,
  "sceneId": "opening",
  "changes": [
    { "layerId": "pulse", "property": "opacity", "value": 0.12 }
  ]
}
```

1. Show the exact data categories leaving the device and whether a paid API request is involved. Default to the prompt, selected visual properties and timing. Exclude raw media, local paths and lyric text unless explicitly selected.
2. Obtain a fresh confirmation for the exact reviewed payload and possible charge, then request structured output through an OpenAI server-side adapter. Keep provider credentials outside the WebView, project files and logs. The optional Node HTTP implementation is connected to the [source developer launcher](../studio/ai/README.md#source-developer-launcher), disabled by default and requires both `--enable-openai --model MODEL_ID` and a creator-supplied server credential. The editor reviews the exact context, provider/model and possible charge before each expiring, one-shot confirmation; separate Apply still controls edits. Portable/desktop launchers remain offline. Routine verification uses mock transport only: no real credential, live API call or billing action.
3. Validate IDs, revision, scene ownership, allowed properties, value ranges and resource limits locally. Reject unknown operations, code, commands, external URLs and paths.
4. Show a temporary preview and a readable diff such as “Pulse opacity 20% → 12%”. Reject stale proposals and offer a new request against the updated scene.
5. Apply the whole accepted change as one undoable transaction. Discard leaves the project untouched. Save the resulting values so export never calls a model.

## Generated artwork

Show the image prompt, output dimensions, count and any reference images before sending. Disclose possible charges, including requests cancelled after submission. Validate the returned format and decoded dimensions, then store accepted artwork in project media under a unique local name. Insert a replaceable image layer and keep the previous background available for undo.

## Failure and test cases

Use a fake provider for routine tests. Cover an invalid layer, out-of-range opacity, stale revision, refusal, timeout, quota failure, cancelled image request and a corrupted response. Never silently repeat a billable request. Confirm that saved artwork and edits reopen after disconnecting the network.

Future storyboard generation may suggest scene boundaries and effects from locally derived energy summaries. Keep executable HTML, Three.js modules, shader source and Codex CLI outside this proposal format. Custom effects need a separate review, resource limits and an export implementation.
