# Contributing

Contributions are welcome.

1. Fork the repository and create a feature branch.
2. Use Node.js 22+ and run `npm test`.
3. Add or update tests for changes in publishing behavior, validation, configuration, or scheduling.
4. Update the technical documentation and changelog for user-facing changes.
5. Open a pull request describing the change, rationale, and test results.

Use only dummy data and mocked APIs during local tests. Do not include real Telegram bot tokens, channel IDs, spreadsheet or script IDs, OAuth credentials, private URLs or editorial content. Do not deploy to another person's Apps Script project.

Preserve the approval contract, duplicate protection and uncertain-delivery handling. Keep the implementation independent of any particular editorial project. Changes to the queue contract require documentation and migration guidance.

Security issues should be reported privately as described in [SECURITY.md](SECURITY.md).

