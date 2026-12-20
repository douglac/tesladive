# Changelog

## 0.2.18 · build 21 · release candidate

- Use the same Mac app for Cloud and self-hosted connections. Package the self-hosted dashboard and viewer from the same source archive as the native app.
- Add a Docker Compose option for a standalone hub behind a local HTTPS proxy.
- Include dashboard license notices, CI checks and a versioned source and DMG verification procedure.

## 0.2.17 · build 20

- Wait up to 60 seconds for a direct connection. Offer encrypted Relay after 30 seconds without shifting the connection panel.
- This release predates the unified archive workflow. Its source snapshot is separate from the 0.2.18 dashboard changes.
