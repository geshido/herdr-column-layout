# Contributing

Issues and pull requests are welcome.

## Development

Requirements:

- Herdr 0.8.2 or newer
- Node.js 18 or newer

Run the full test suite before submitting a change:

```bash
npm test
```

Behavior changes should include tests. Changes involving live pane movement should also verify that terminal identity, focus, and staging-tab cleanup are preserved.

Please do not include credentials, local Herdr state, session files, or machine-specific paths in issues or pull requests.
