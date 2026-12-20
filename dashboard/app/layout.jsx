// SPDX-License-Identifier: GPL-3.0-only
import '../style.css'
export const metadata = {
  title: 'Tesla Dive — Skydive on your Tesla',
  description:
    'Access your Mac and work with Grok, Claude and Codex from the browser in your parked Tesla.',
  icons: {
    icon: [
      { url: '/app/media/tesla-dive.svg', media: '(prefers-color-scheme: light)' },
      { url: '/app/media/tesla-dive-white.svg', media: '(prefers-color-scheme: dark)' },
    ],
  },
}
export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
