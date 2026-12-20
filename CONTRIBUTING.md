# Contributing

Start with the [README](README.md) and [architecture](ARCHITECTURE.md). Keep changes small and focused. Explain what a user can do after the change, how you tested it and what remains hardware-dependent. For vulnerability reports, use [SECURITY.md](SECURITY.md).

Follow the [code of conduct](CODE_OF_CONDUCT.md) and [branding guidance](TRADEMARKS.md). The read-only CI workflow checks the hub, dashboard, container and Mac. It uses synthetic data and has no publishing step. Run `sh scripts/test-container.sh` with Docker Compose after staging your changes. It builds from the Git index.

## Local setup

Install Node.js 22.14 or later and npm. Full tests also need macOS 14 or later, Apple Command Line Tools and Google Chrome. Install cloudflared only to validate tunnel ingress rules. The default tests require no account, API key, DNS record, live connector or screen recording permission.

```sh
npm ci --ignore-scripts
npm ci --prefix dashboard --ignore-scripts
npm run test:server
```

The server suite runs on Linux or macOS. On a Mac, use `npm run verify` for the source checks, formatting check, native build, bundle inspection, menu startup and complete test suite. Quit any local app built from this checkout before replacing its bundle. Test servers use separate loopback ports, disposable records and a fake email sender. Browser tests run headlessly. The native media test uses a generated image and a tone. Do not test with another person's display, microphone or live account.

| Command | Purpose |
| --- | --- |
| `npm run format` | Format JavaScript, HTML, CSS and package metadata |
| `xcrun swift-format format --configuration .swift-format --in-place mac/*.swift` | Format Swift when the tool is installed |
| `npm run build` | Build and locally sign the Mac app from an explicit resource list |
| `npm run check:menu` | Check menu and packaged service on an isolated port |
| `npm test` | Run all tests after the Mac app has been built |
| `npm run check:source` | Check the Git index for private paths, common credential formats and missing source headers |
| `npm run check:bundle` | Inspect a built app for private data and verify selected packaged resources |

## Before committing

1. Write user-facing text, accessibility labels, emails, tests and documentation in English. Keep menu and button names consistent with the app.
2. If you have no custom Git hook configuration, opt in with `git config --local core.hooksPath .githooks`. The hook checks the index and runs [Gitleaks](https://github.com/gitleaks/gitleaks) when installed. Review existing hook settings before changing them.
3. Use test domains such as `example.test`, generated fixture data and synthetic media. Never stage an actual environment file, tunnel credentials, browser profile, OS path, production log or data directory. Ensure your Git author email is suitable for public history.
4. Review `git diff --cached --stat` and `git diff --cached --check`. Run `npm run check:source`. With Gitleaks installed, use `gitleaks git --pre-commit --staged --redact --ignore-gitleaks-allow`. Automated checks cannot guarantee that a diff is safe.
5. Add tests for changed behavior, including rejection and cleanup where relevant. Record measurements as ranges and identify the media source and transport. Update documentation, privacy disclosures or release notes when behavior changes.
6. Submit original work you have permission to contribute under [GPL-3.0-only](LICENSE). Keep notices for third-party material. Include no proprietary assets or personal data.

## Review priorities

Changes to login, enrollment, local routing, screen capture and teardown need a clear account of the trust boundary. Treat failing synthetic tests as regressions until explained. A desktop browser pass does not verify vehicle firmware. Discuss design changes before replacing an authentication or transport protocol.

## From issue to merge

Search existing reports first. For a bug, include the smallest synthetic reproduction and the expected result. Discuss protocol changes, new permissions, vehicle actions and dependencies before implementation. Use the private process in [SECURITY.md](SECURITY.md) for vulnerabilities.

Branch from current main and open one focused pull request. Link the public issue if applicable. Describe rollback, compatibility with older agents and any new data leaving the device. Keep generated distributions out of Git. Include the source for changes, SPDX headers for new code and the origin and terms of any reused material. Contributions are accepted under GPL-3.0-only.

Maintainers should require passing checks, resolved review threads and an independent review before merging. Ask a maintainer familiar with the affected boundary to review pairing, updates, capture, input or vehicle commands. Never run untrusted patches with signing credentials or production configuration. For vehicle tests use simulated data only. Reviewers should verify that a refused or expired request causes no action.

For documentation captures, use the headless browser suite in a disposable checkout. Inspect the sign-in, computers, stream and keyboard screenshots individually. Use only the synthetic test feed and reserved test account. Omit codes, QR images, browser chrome, metadata and diagnostics. Never photograph a live session.
