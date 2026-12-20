# Third-party software

The npm runtime dependencies include [ws](https://github.com/websockets/ws). Its MIT license and copyright notices travel with the bundled library in `Contents/Resources/runtime/node_modules/ws/LICENSE`. The exact release and integrity hashes are in [package-lock.json](package-lock.json).

| Component | Role | Terms |
| --- | --- | --- |
| [noVNC 1.7.0](https://github.com/novnc/noVNC/tree/v1.7.0) | Unmodified modules for local Screen Sharing authentication and the browser lock-screen viewer, including pako | [MPL-2.0 and included notices](https://github.com/novnc/noVNC/blob/v1.7.0/LICENSE.txt), pako MIT |
| [Node.js](https://nodejs.org/) | Embedded in the Mac app with Node-LICENSE.txt | [Node.js license and notices](https://github.com/nodejs/node/blob/main/LICENSE) |
| [Sparkle](https://sparkle-project.org/) | Embedded Mac updater | Sparkle-LICENSE.txt in the app resources |
| Next.js, React, React DOM, scheduler, qrcode.react and styled-jsx | Dashboard | See individual notices in `runtime/dashboard/node_modules/` and the [dashboard lockfile](dashboard/package-lock.json) |
| [Playwright Core](https://github.com/microsoft/playwright) | Development and browser tests | [Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE) |
| [Prettier](https://github.com/prettier/prettier) | Development and formatting | [MIT](https://github.com/prettier/prettier/blob/main/LICENSE) |
| [cloudflared](https://github.com/cloudflare/cloudflared) | Optional, installed separately for tunnels | [Apache-2.0](https://github.com/cloudflare/cloudflared/blob/master/LICENSE) |
| [BlackHole](https://github.com/ExistentialAudio/BlackHole) | Optional, installed separately for microphone routing | [Upstream license](https://github.com/ExistentialAudio/BlackHole/blob/master/LICENSE) |

The packaged runtime includes noVNC sources, `AUTHORS`, `LICENSE.txt`, the upstream license texts and `vendor/pako/LICENSE` under `node_modules/@novnc/novnc/`. The viewer serves the original modules at `/novnc/core/` and `/novnc/vendor/pako/lib/`. Notices are available from `/novnc/LICENSE.txt` on the same site.

The build uses Apple system frameworks and the Swift toolchain. Chrome is a separate prerequisite for browser tests. The app does not include Chrome, cloudflared, BlackHole or Skydive. Resend, Cloudflare and ChatGPT are separate services subject to their own terms.

[Pocketdive](https://github.com/Samraaj/Pocketdive) inspired the pairing and viewer workflow. Tesla Dive was implemented independently. No Pocketdive source or artwork is included.

## Optional services and build tools

The standalone Fleet service uses [pg](https://github.com/brianc/node-postgres) (MIT, [lockfile](fleet/package-lock.json)). The optional vehicle tool uses the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [Zod](https://github.com/colinhacks/zod) (MIT, [lockfile](vehicle-tool/package-lock.json)). The default hub image and Mac runtime omit these packages. The Mac app includes the vehicle catalog. Retain upstream licenses if distributing a separate installation with dependencies.

The dashboard lockfile includes platform-specific image processing packages with LGPL and Apache terms. Review the files actually shipped, including compiled JavaScript and embedded notices, on each release. A lockfile alone does not establish redistribution rights. Include the matching source and notices for redistributed components as required by their licenses.
