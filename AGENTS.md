# Working on VerseMotion

Read [README.md](README.md) for the state of the checkout and [ROADMAP.md](ROADMAP.md) for the proposed sequence. Separate shipped behavior from design proposals when reporting work.

- The current app uses Node, React and Remotion. See [testing](docs/TESTING.md) for the available commands and what the smoke tests cover.
- Keep local media, API keys, renders, dependency caches and personal project files out of commits. Use synthetic fixtures for reproducible checks.
- For rendering changes, report output dimensions, frame count, audio sync and any omitted effects alongside speed measurements.
- Keep the [project example](docs/examples/first-cut.versemotion.json) and [format](docs/PROJECT_SCHEMA.md) aligned when changing the proposed contract.
- Record the evidence for renderer choices in [decision 001](docs/decisions/001-render-engine.md). Describe new setup commands when they become runnable.

Start with the [task workflow](docs/index.md#task-workflow); `npm run check` checks the reference app. Use the [setup receipt](.harness/manifest.json) for command mappings and known gaps.
