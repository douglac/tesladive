// SPDX-License-Identifier: GPL-3.0-only
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Derived from the checksum-verified v24.24.0 archives in embed-node.sh.
// The offsets below are part of these exact thin Mach-O builds, not a general parser.
const releases = {
  arm64: {
    codeSize: 121874480,
    digest: '29f707648d415fa7c8594a033b5ee796cd9db9b1b4b375ee119e349f6136c179',
  },
  x64: {
    codeSize: 125296832,
    digest: 'f23aaa2beaab03f00238afe0d205ddca2227baa2bb8245b27274fc2e906b1df3',
  },
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

export function verifyRuntime(path, info) {
  const release = releases[process.arch]
  if (
    !release ||
    !(info.mode & 0o111) ||
    info.size <= release.codeSize ||
    info.size > release.codeSize + 2 * 1024 * 1024
  )
    throw Error('Unexpected embedded Node executable size, mode or architecture.')

  // Re-signing changes the trailing signature and three length fields.
  // Check their bounds before normalizing only those lengths in memory.
  const bytes = readFileSync(path)
  const linkEdit = 1760
  const signature = 2432
  const fileSize = bytes.length - Number(bytes.readBigUInt64LE(linkEdit + 40))
  const vmSize = Number(bytes.readBigUInt64LE(linkEdit + 32))
  if (
    bytes.readUInt32LE(signature + 8) !== release.codeSize ||
    bytes.readUInt32LE(signature + 12) !== bytes.length - release.codeSize ||
    Number(bytes.readBigUInt64LE(linkEdit + 48)) !== fileSize ||
    ![4096, 16384].some((page) => Math.ceil(fileSize / page) * page === vmSize)
  )
    throw Error('Invalid embedded Node signature layout.')
  bytes.writeBigUInt64LE(0n, linkEdit + 32)
  bytes.writeBigUInt64LE(0n, linkEdit + 48)
  bytes.writeUInt32LE(0, signature + 12)
  if (sha256(bytes.subarray(0, release.codeSize)) !== release.digest)
    throw Error('Embedded Node does not match the pinned official runtime.')

  // Verify the original on-disk signature without executing the helper.
  execFileSync('/usr/bin/codesign', [
    '--verify',
    '--strict',
    '-R=identifier "local.tesladive.menu.node"',
    path,
  ])
}

export function verifyNodeLicense(path) {
  if (
    sha256(readFileSync(path)) !==
    '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b'
  )
    throw Error('Unexpected embedded Node license.')
}
