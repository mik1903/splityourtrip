// Local QA only. Run against the generated test images, never the user's library.
import Foundation
import Vision

let directory = FileManager.default.temporaryDirectory
  .appendingPathComponent("syt-qa-" + UUID().uuidString, isDirectory: true)
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                        attributes: [.posixPermissions: 0o700])
guard CommandLine.arguments.count == 6 else {
  fatalError("Provide the five generated receipt test samples")
}
for path in CommandLine.arguments.dropFirst() {
  let url = URL(fileURLWithPath: path)
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  try VNImageRequestHandler(url: url, options: [:]).perform([request])
  let text = request.results?.compactMap { $0.topCandidates(1).first?.string }
    .joined(separator: "\n") ?? ""
  guard !text.isEmpty else { fatalError("No OCR output for " + url.lastPathComponent) }
  try text.write(to: directory.appendingPathComponent(url.lastPathComponent + ".txt"),
                 atomically: true, encoding: .utf8)
}
print(directory.path)
