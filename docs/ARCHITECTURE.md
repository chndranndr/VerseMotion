# System architecture

Proposed desktop design. The diagram shows data ownership and the two consumers of the same scene evaluator.

```mermaid
flowchart TD
  UI[React editor] -->|Edit commands| Core[Local project store]
  AI[Optional AI adapter] -->|Proposed changes| UI
  Core -->|Revision and asset references| Eval[Scene evaluator]
  Media[Local files] --> Probe[Media probe and analysis]
  Probe -->|Metadata and audio features| Eval
  Media --> Decode[Decoder]
  Decode --> Draw[Frame renderer]
  Eval -->|Ordered drawing commands| Draw
  Draw --> Preview[Preview surface]
  Draw --> Encode[Video encoder]
  Media -->|Selected audio| Mux[Audio trim and mux]
  Encode --> Mux
  Mux --> Output[Local MP4]
```

## Boundaries

| Owner | State and responsibilities |
| --- | --- |
| Editor | Selection, zoom, playhead, tool mode and pending edits. Send compact edits across the desktop bridge. |
| Project store | Validate edits, assign monotonically increasing revisions, manage undo and atomic saves. Own the [document](PROJECT_SCHEMA.md). |
| Media worker | Probe streams, decode by timestamp, generate proxies and [audio features](AUDIO_ENGINE.md). Bound memory and honor cancellation. |
| Evaluator | Resolve visible layers, transforms, keyframes and audio bindings at a project time. Return ordered drawing instructions. |
| Renderer | Apply instructions to a preview or export surface. Negotiate capabilities before starting. |
| Export worker | Own a frozen revision, job identifier, output path and cancellation token. Emit stage, rendered frames, total frames and failure detail. |
| AI adapter | Receive only approved input. Return a proposal tied to the selected revision. No direct project or filesystem writes. |

## Example edit

Dragging a caption updates the temporary canvas overlay. On release the editor submits a layer ID, base revision and new position. The store validates the edit, records one undo operation and publishes the next revision. A preview produced for the previous revision is discarded. An existing export continues with its frozen inputs.

## Storage and process boundaries

Keep the project JSON and user-managed assets separate from regenerable proxies, thumbnails and analysis. Write autosaves beside a recovery manifest in app data. Store credentials in OS-backed storage when available. Limit media access to user-selected files and project assets.

The desktop bridge carries commands, handles and progress events. Benchmark a shared surface or a bounded frame transport for preview before selecting the integration. A 1920 × 1080 RGBA frame occupies about 7.9 MiB. Sending 30 such frames per second through JSON would add substantial copying and serialization costs.

A crashed worker marks its job failed. The editor keeps the last saved project, shows the failed stage and offers retry. See [render lifecycle](RENDER_ENGINE.md).
