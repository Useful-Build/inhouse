// Reads every word in a picture with Apple's Vision, and the colour each run of words is printed on:
//   swift read.swift <picture>   ->   [{"text": "...", "ground": [r, g, b]}]
// Its language correction is off: it would turn a misspelt word on a label back into the right one.
import AppKit
import Vision

struct Seen: Encodable { let text: String; let ground: [Int] }

guard CommandLine.arguments.count == 2,
      let image = NSImage(contentsOfFile: CommandLine.arguments[1])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fatalError("not a picture: \(CommandLine.arguments.dropFirst())")
}
let (w, h) = (image.width, image.height)
var pixels = [UInt8](repeating: 0, count: w * h * 4)
let canvas = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                       bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
canvas.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))

/// The commonest colour in a box (counted in steps of 16, then averaged): what the words are printed on, not the words.
func ground(_ box: CGRect) -> [Int] {
    var sums: [Int: (n: Int, r: Int, g: Int, b: Int)] = [:]
    let xs = max(0, Int(box.minX * Double(w)))..<min(w, Int(box.maxX * Double(w)) + 1)
    // Vision counts up from the bottom, the pixels down from the top.
    let ys = max(0, Int((1 - box.maxY) * Double(h)))..<min(h, Int((1 - box.minY) * Double(h)) + 1)
    for y in ys {
        for x in xs {
            let at = (y * w + x) * 4
            let (r, g, b) = (Int(pixels[at]), Int(pixels[at + 1]), Int(pixels[at + 2]))
            let s = sums[(r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)] ?? (0, 0, 0, 0)
            sums[(r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)] = (s.n + 1, s.r + r, s.g + g, s.b + b)
        }
    }
    let top = sums.values.max { $0.n < $1.n }!
    return [top.r / top.n, top.g / top.n, top.b / top.n]
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-US"]
try VNImageRequestHandler(cgImage: image).perform([request])
let seen = (request.results ?? []).compactMap { r in r.topCandidates(1).first.map { Seen(text: $0.string, ground: ground(r.boundingBox)) } }
print(String(data: try JSONEncoder().encode(seen), encoding: .utf8)!)
