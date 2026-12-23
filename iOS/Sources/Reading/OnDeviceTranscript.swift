import AVFAudio
import Foundation
import Speech

@available(iOS 26.0, macCatalyst 26.0, macOS 26.0, *)
enum OnDeviceTranscript {
    static func installed(_ requested: Locale) async -> Locale? {
        guard SpeechTranscriber.isAvailable,
            let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requested),
            await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier })
        else { return nil }
        return locale
    }
    static func recognize(_ url: URL, locale: Locale) async throws -> String {
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let file = try AVAudioFile(forReading: url)
        async let transcript: String = collect(transcriber)
        try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
        let result = try await transcript
        withExtendedLifetime(analyzer) {}
        return result
    }
    private static func collect(_ module: SpeechTranscriber) async throws -> String {
        var result = ""
        for try await section in module.results where section.isFinal {
            result += String(section.text.characters)
        }
        return result.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
