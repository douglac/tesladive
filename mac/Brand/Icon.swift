// SPDX-License-Identifier: GPL-3.0-only
import AppKit

// Render the same vector as the menu template at each native icon resolution.
let mark = NSImage(contentsOfFile: "mac/Brand/tesla-dive.svg")!
let output = URL(fileURLWithPath: CommandLine.arguments[1])
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = points * scale
        let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)!
        let context = NSGraphicsContext.current!.cgContext
        let factor = CGFloat(pixels) / 1024
        context.scaleBy(x: factor, y: factor)
        let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824),
                                xRadius: 188, yRadius: 188)
        context.saveGState()
        context.setShadow(offset: CGSize(width: 0, height: -12 * factor), blur: 20 * factor,
                          color: NSColor.black.withAlphaComponent(0.35).cgColor)
        NSColor.black.setFill()
        tile.fill()
        context.restoreGState()
        NSGradient(colors: [
            NSColor(srgbRed: 0.21, green: 0.33, blue: 0.50, alpha: 1),
            NSColor(srgbRed: 0.06, green: 0.10, blue: 0.17, alpha: 1), .black
        ])!.draw(in: tile, angle: -90)
        NSColor.white.withAlphaComponent(0.26).setStroke()
        tile.lineWidth = 3
        tile.stroke()
        let rect = NSRect(x: 182, y: 236, width: 660, height: 660 * 785.5 / 1012)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        mark.draw(in: rect)
        context.setBlendMode(.sourceIn)
        NSGradient(colors: [.white, NSColor(white: 0.72, alpha: 1), .white,
                            NSColor(white: 0.66, alpha: 1)])!.draw(in: rect, angle: -75)
        context.endTransparencyLayer()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 1 ? "" : "@2x"
        let file = "icon_\(points)x\(points)\(suffix).png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(file))
    }
}
