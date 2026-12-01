# Security policy

## Reporting a vulnerability

Please report security issues privately using GitHub's **Security → Report a vulnerability** option (when enabled), or contact the maintainer privately. Do not open a public issue containing credentials, private URLs, channel IDs, unpublished messages, or personal data.

Include a description, affected version or commit, reproduction steps using dummy values, and the potential impact. Redact logs, screenshots, and configuration files before sharing. There is no guaranteed response SLA.

## Safe configuration

- Real Telegram bot tokens belong in Apps Script Script Properties, not in Git.
- Keep real spreadsheet IDs, channel IDs, Apps Script IDs, OAuth credentials and unpublished content out of the repository, including commits, issues, and logs.
- The example configuration files contain placeholders only. Do not replace them with working credentials.
- Keep `PUBLISHING_ENABLED=false` until you have verified your own test channel and queue.
- Treat the queue's write permissions as a security boundary: anyone able to edit approval fields could arrange a publication. Limit access to trusted editors.
- Optional deployment workflows require private credentials. Never provide deployment secrets to untrusted pull request code or fork workflows.
- If a credential is exposed, revoke or rotate it immediately and remove it from the affected history and logs.

