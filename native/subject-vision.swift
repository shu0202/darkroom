// Finds the subject of a photo with Apple's Vision framework (macOS 14 or later).
//
//   subject-vision <width> <height>   < RGB bytes (8 bits, top row first)   > mask bytes (one per pixel)
//
// No output and exit code 0 = no subject in the photo. Exit code 3 = this Mac cannot do it (an older
// macOS); the app then uses its other detector (src/main/subject.ts).
import CoreGraphics
import CoreVideo
import Foundation
import Vision

func fail(_ message: String, _ code: Int32 = 1) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(code)
}

let args = CommandLine.arguments
guard args.count == 3, let width = Int(args[1]), let height = Int(args[2]), width > 0, height > 0 else {
  fail("Usage: subject-vision <width> <height>")
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard input.count == width * height * 3 else { fail("Expected \(width * height * 3) bytes, got \(input.count)") }
guard
  let provider = CGDataProvider(data: input as CFData),
  let image = CGImage(
    width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 24, bytesPerRow: width * 3,
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
    provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
else { fail("Could not make the image") }

@available(macOS 14.0, *)
func writeMask() throws {
  let handler = VNImageRequestHandler(cgImage: image)
  let request = VNGenerateForegroundInstanceMaskRequest()
  try handler.perform([request])
  guard let found = request.results?.first, !found.allInstances.isEmpty else { return }

  // One 32-bit float per pixel, 0 … 1, at the size of the image
  let mask = try found.generateScaledMaskForImage(forInstances: found.allInstances, from: handler)
  guard
    CVPixelBufferGetPixelFormatType(mask) == kCVPixelFormatType_OneComponent32Float,
    CVPixelBufferGetWidth(mask) == width, CVPixelBufferGetHeight(mask) == height
  else { fail("Unexpected mask format") }
  CVPixelBufferLockBaseAddress(mask, .readOnly)
  let base = CVPixelBufferGetBaseAddress(mask)!
  let rowBytes = CVPixelBufferGetBytesPerRow(mask)
  var out = Data(count: width * height)
  out.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
    for y in 0..<height {
      let row = base.advanced(by: y * rowBytes).assumingMemoryBound(to: Float32.self)
      for x in 0..<width { bytes[y * width + x] = UInt8(max(0, min(255, (row[x] * 255).rounded()))) }
    }
  }
  CVPixelBufferUnlockBaseAddress(mask, .readOnly)
  FileHandle.standardOutput.write(out)
}

if #available(macOS 14.0, *) {
  do {
    try writeMask()
  } catch {
    fail("Vision: \(error.localizedDescription)")
  }
} else {
  fail("Subject detection needs macOS 14", 3)
}
