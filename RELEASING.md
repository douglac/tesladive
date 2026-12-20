# Release checklist

The repository and the hosted viewer are separate. Pushing a commit does not deploy a server, publish a package or create a Mac download. A private preview must stay private until the owner explicitly authorizes a visibility change.

## Source review

1. Use a fresh clone at the release commit. Inspect the repository owner, visibility, contributors, all proposed refs, commit author addresses, issue templates and CI permissions. Keep local backups, deployment values and operational history out.
2. Run `npm ci --ignore-scripts`, `npm ci --prefix dashboard --ignore-scripts`, `npm audit`, `npm run verify` and `gitleaks git --log-opts="--all" --redact --ignore-gitleaks-allow`. Investigate all warnings. Verify that any skipped connector test is covered on a machine with cloudflared installed.
3. Confirm [LICENSE](LICENSE), [third-party notices](THIRD_PARTY.md), [privacy](PRIVACY.md), [security](SECURITY.md) and [self-hosting](docs/SELF_HOSTING.md) reflect the release. Check that all screenshots are reproductions from synthetic tests. Check the links in the README and all user guides.
4. Confirm that an agent built with only production dependencies can launch, that a self-hosted user can choose a different domain and sender, and that the standard tests never create a public tunnel.
5. Before opening a public repository, enable a private vulnerability reporting channel, review Actions permissions and billing, set branch protection as available and get explicit owner approval. Never change the visibility of a repository containing private history.

## Mac distribution

- Build in an isolated checkout with Chrome installed for the headless dashboard checks. Set the version in `mac/Info.plist`. Confirm the supported processor architecture, minimum OS, Node prerequisite and rebuild behavior. The current build targets the machine's architecture and uses local ad hoc signing.
- Check `npm run check:bundle` and `codesign --verify --deep --strict "artifacts/Tesla Dive.app"`. Inspect the app for local paths, user state, debug files, provider keys and unrelated files. Verify `ws` license preservation.
- An ad hoc build is for local use. For a downloadable binary, arrange appropriate signing and notarization, validate Gatekeeper acceptance and test a fresh install on another Mac. Never package signing identities or notarization secrets.
- Provide the exact corresponding source, build instructions, GPL text and third-party notices to recipients. Build the source archive from the reviewed tag with Git, never from the working directory. Verify archive contents and publish checksums alongside approved artifacts.

## Hosted changes

Deploy only during an authorized window. Protect the private deployment settings, check agent compatibility and follow the [upgrade instructions](docs/SELF_HOSTING.md#state-migration-and-recovery). Keep old files only until the new link is verified. Use synthetic media on an isolated endpoint first. After rollout, verify DNS, HTTPS, denial of private routes and rejection of anonymous WebSockets. Keep a known-good version available for rollback. Avoid cutting an active session for a release check.

If distributing the browser client, retain its source, copyright and license notices. See the [GPL v3 text](LICENSE) for the applicable source distribution requirements.

## Prepare a release pair

Use this repository for every new installer. Do not build from a hosted website checkout. Review the change log, bump both plist versions, commit, run the checks above and run `sh scripts/release.sh --local` on the target Mac architecture. The script extracts a Git ZIP into a temporary directory, installs both locked dependency sets, tests the hub and dashboard, packages and tests the DMG, then creates BUILD.txt and SHA256SUMS. It refuses dirty trees and existing output directories. The local output is for testing only.

After review, mark the changelog entry released, repeat verification and create a signed annotated tag named v followed by the exact version. Use a protected release machine with DIVE_SIGN_IDENTITY and DIVE_NOTARY_PROFILE supplied privately. Run `sh scripts/release.sh --official` at that tag. This submits the image to Apple and checks the stapled ticket. It does not publish anything. Follow [Mac distribution](mac/Distribution.md) separately for Sparkle.

Publish the four files in the matching `artifacts/releases/` directory together, with the [verification guide](docs/DISTRIBUTION.md). Check the downloaded copies and enable immutable releases before distributing links. Never replace an existing tag or binary. For corrections increment both versions and publish a new release. Retain source and notices alongside previous downloads.

## Public repository gate

Review the actual destination, default branch and all refs before linking to GitHub. Check issue and advisory links from an account without write access. Verify a working private contact for conduct reports and security issues. Inspect historical author and committer metadata, attachments, workflow logs, releases and caches separately. Enable secret scanning and push protection where available. Require review and successful checks on main, restrict force pushes and keep signing credentials out of pull request jobs.

Run the following from the reviewed source root in addition to the checks above. The schema test lists tools without calling a vehicle action.

```sh
for project in . dashboard fleet vehicle-tool; do
  npm audit --prefix "$project" --package-lock-only --ignore-scripts || exit 1
done
npm ci --prefix vehicle-tool --ignore-scripts
node --test vehicle-tool/schema.test.js test/fleet.test.js
```

Review asset ownership, component licenses and corresponding source separately for the app, container and browser distribution. Confirm the updater feed and signing keys belong to the intended distributor. Publish only with explicit owner authorization.
