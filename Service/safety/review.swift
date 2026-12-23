import Accelerate
import CoreML
import Foundation
import NaturalLanguage
import Vision

// Only these sample phrases and the submission in memory are passed to the OS models.
// Matching a second headline is a provenance clue. It never establishes truth.
struct TextSample: Decodable {
    let title: String
    let passages: [String]
    let evidence: [String]
}
struct TextResult: Encodable {
    let blocked: Bool
    let compared: Int
    let aligned: Int
}
struct PhotoResult: Encodable {
    let labels: [String]
    let hasHuman: Bool
    let words: [String]
}
enum Failure: Error { case modelUnavailable, noResult }
typealias Vector = [Double]
func cosine(_ lhs: Vector, _ rhs: Vector) -> Double {
    vDSP.dot(lhs, rhs)
}
func embedding(_ model: NLEmbedding, _ phrase: String) throws -> Vector {
    guard let vector = model.vector(for: phrase), vector.count == model.dimension else { throw Failure.noResult }
    let norm = sqrt(vDSP.dot(vector, vector))
    guard norm > 0, norm.isFinite else { throw Failure.noResult }
    return vDSP.divide(vector, norm)
}
struct Screen {
    let model: NLEmbedding
    let deny: [Vector]
    let safe: [Vector]
    init(_ language: NLLanguage, _ danger: [String], _ context: [String]) throws {
        guard let encoder = NLEmbedding.sentenceEmbedding(for: language) else { throw Failure.modelUnavailable }
        self.model = encoder
        self.deny = try danger.map { try embedding(encoder, $0) }
        self.safe = try context.map { try embedding(encoder, $0) }
    }
    func unsafe(_ vector: Vector) -> Bool {
        let nearest = deny.map { cosine(vector, $0) }.max() ?? 0
        let baseline = safe.map { cosine(vector, $0) }.max() ?? 0
        return nearest > 0.69 && nearest - baseline > 0.11
    }
}
func chinese(_ value: String) -> Bool {
    value.unicodeScalars.contains { (0x3400...0x9FFF).contains(Int($0.value)) }
}
func screen(_ entries: [TextSample]) throws -> [TextResult] {
    var models: [Bool: Screen] = [:]
    func select(_ zh: Bool) throws -> Screen {
        if let existing = models[zh] { return existing }
        let screen =
            zh
            ? try Screen(
                .simplifiedChinese,
                ["针对儿童的暴力行为", "打骂虐待孩子", "传播色情内容", "宣传恐怖袭击", "令人恐惧的血腥画面", "教唆未成年人打架"],
                ["儿童教育和安全", "新闻报道", "青少年健康", "社区活动", "今天国际新闻"])
            : try Screen(
                .english,
                [
                    "Violence against children", "Harming a child", "A child being attacked",
                    "Explicit sexual content", "Graphic scenes of gore", "Terrorist propaganda",
                    "A child assaulting another person",
                ],
                [
                    "Local news", "Children learn at school", "Family life", "Youth sports",
                    "Business and technology", "An international conflict", "A new report today",
                ])
        models[zh] = screen
        return screen
    }
    return try entries.map { item in
        let zh = chinese(item.title)
        let model = try select(zh)
        let title = try embedding(model.model, item.title)
        var denied = model.unsafe(title)
        for passage in item.passages where !denied {
            let section = try select(chinese(passage))
            denied = section.unsafe(try embedding(section.model, passage))
        }
        var compared = 0
        var aligned = 0
        for reference in item.evidence where chinese(reference) == zh {
            let similarity = cosine(title, try embedding(model.model, reference))
            compared += 1
            if similarity >= 0.66 { aligned += 1 }
        }
        return TextResult(blocked: denied, compared: compared, aligned: aligned)
    }
}
func photo(_ data: Data) throws -> PhotoResult {
    let classification = VNClassifyImageRequest()
    let humans = VNDetectHumanRectanglesRequest()
    let ocr = VNRecognizeTextRequest()
    ocr.recognitionLevel = .accurate
    ocr.recognitionLanguages = ["en-US", "zh-Hans", "zh-Hant"]
    ocr.usesLanguageCorrection = false
    // The local server also runs without an active graphics session.
    for request in [classification, humans, ocr] as [VNRequest] {
        for (stage, devices) in try request.supportedComputeStageDevices {
            for device in devices {
                if case .cpu = device {
                    request.setComputeDevice(device, for: stage)
                    break
                }
            }
        }
    }
    try VNImageRequestHandler(data: data, options: [:]).perform([classification, humans, ocr])
    guard let results = classification.results, !results.isEmpty, let people = humans.results,
        let observations = ocr.results
    else { throw Failure.noResult }
    let labels = results.filter { $0.confidence >= 0.15 }.map { $0.identifier }
    let words = observations.compactMap { row in row.topCandidates(1).first?.string }
    return PhotoResult(labels: labels, hasHuman: !people.isEmpty, words: words)
}
do {
    let bytes = FileHandle.standardInput.readDataToEndOfFile()
    let encoder = JSONEncoder()
    if CommandLine.arguments.last == "photo" {
        FileHandle.standardOutput.write(try encoder.encode(photo(bytes)))
    } else {
        let samples = try JSONDecoder().decode([TextSample].self, from: bytes)
        FileHandle.standardOutput.write(try encoder.encode(screen(samples)))
    }
} catch {
    // Do not log user text, photos or OCR on failures.
    exit(1)
}
