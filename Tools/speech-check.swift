import Foundation

@main struct CheckTranscript {
    static func main() async throws {
        guard let locale = await OnDeviceTranscript.installed(Locale(identifier: "en-US")) else {
            print("Missing local English speech model.")
            exit(2)
        }
        let text = try await OnDeviceTranscript.recognize(
            URL(fileURLWithPath: CommandLine.arguments[1]), locale: locale)
        print("Recognized synthetic comment:", text)
        guard text.lowercased().contains("library"), text.lowercased().contains("monday") else { exit(1) }
    }
}
