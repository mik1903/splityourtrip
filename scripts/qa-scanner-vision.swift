// Local simulator test only. Read only the five synthetic files in the QA directory.
import Foundation
import Vision
let dir = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
precondition(dir.lastPathComponent == "qa09-images")
for id in (0...4).reversed() {
  let input = dir.appendingPathComponent("\(id).jpg")
  let deadline = Date().addingTimeInterval(150)
  while !FileManager.default.fileExists(atPath: input.path) {
    if Date() >= deadline { fatalError("No simulator image for sample \(id)") }
    Thread.sleep(forTimeInterval: 0.4)
  }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  try VNImageRequestHandler(url:input, options:[:]).perform([request])
  var lines = [[String: Any]]()
  var plain = [String]()
  for item in request.results ?? [] {
    guard let text = item.topCandidates(1).first?.string,
      !text.lowercased().contains("expected amount") else { continue }
    let box = item.boundingBox
    let word: [String: Any] = ["WordText":text,"Top":1-box.maxY,"Left":box.minX,"Height":box.height]
    lines.append(["Words":[word]])
    plain.append(text)
  }
  let page: [String: Any] = ["ParsedText":plain.joined(separator:"\n"),"TextOverlay":["Lines":lines]]
  try JSONSerialization.data(withJSONObject:page).write(to:dir.appendingPathComponent("\(id).json"),options:.atomic)
  print("Sample \(id): \(lines.count) local OCR boxes")
}
