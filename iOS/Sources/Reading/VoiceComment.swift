import AVFoundation
import Foundation
import Observation
import Speech

/// The speech recognizer reads a temporary WAV locally. Only a deliberate
/// Post action can send the recording and its transcript to the news service.
@MainActor @Observable
final class VoiceComment {
    enum Mode { case idle, requesting, recording, transcribing, ready }
    private(set) var mode = Mode.idle
    private(set) var transcript = ""
    private(set) var audio: Data?
    private(set) var seconds = 0
    private(set) var playing: String?
    var warning = ""
    @ObservationIgnored private var generation = UUID()
    @ObservationIgnored private var current: URL?
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var recognition: SFSpeechRecognitionTask?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var playback: Task<Void, Never>?
    @ObservationIgnored private var installedLocale: Locale?
    @ObservationIgnored private var localTask: Task<Void, Never>?
    @ObservationIgnored private var recognizer: SFSpeechRecognizer?

    func start() async {
        guard mode == .idle else { return }
        reset()
        let key = generation
        mode = .requesting
        let id = Locale.preferredLanguages.first ?? Locale.current.identifier
        if #available(iOS 26.0, macCatalyst 26.0, *) {
            let language = await OnDeviceTranscript.installed(Locale(identifier: id))
            guard key == generation else { return }
            installedLocale = language
        }
        if installedLocale == nil {
            guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: id)),
                recognizer.supportsOnDeviceRecognition
            else {
                fail(
                    "On-device speech recognition is unavailable in your device language. You can type a comment instead."
                )
                return
            }
            let speech: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
            guard key == generation else { return }
            guard speech == .authorized else {
                fail("Allow speech recognition in system settings, or type a comment.")
                return
            }
            self.recognizer = recognizer
        }
        let granted = await AVAudioApplication.requestRecordPermission()
        guard key == generation else { return }
        guard granted else {
            fail("Allow microphone access in system settings, or type a comment.")
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: .defaultToSpeaker)
            try session.setActive(true)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(
                "comment-" + key.uuidString + ".wav")
            current = url
            let capture = try AVAudioRecorder(
                url: url,
                settings: [
                    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000.0, AVNumberOfChannelsKey: 1,
                    AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
                ])
            guard capture.record(forDuration: 30) else {
                fail("The microphone could not start.")
                return
            }
            recorder = capture
            mode = .recording
            timer = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(200))
                    guard !Task.isCancelled, let self, self.generation == key, self.mode == .recording else { return }
                    self.seconds = Int(capture.currentTime.rounded(.down))
                    if !capture.isRecording || self.seconds >= 30 {
                        self.stop()
                        return
                    }
                }
            }
        } catch { fail("Recording unavailable. Check your microphone and try again.") }
    }

    func stop() {
        guard mode == .recording, let url = current else { return }
        recorder?.stop()
        recorder = nil
        endSession()
        timer?.cancel()
        guard let bytes = try? Data(contentsOf: url), bytes.count > 3244, bytes.count < 1_050_000 else {
            fail("Please record a longer comment.")
            return
        }
        mode = .transcribing
        let key = generation
        if #available(iOS 26.0, macCatalyst 26.0, *), let locale = installedLocale {
            localTask = Task { [weak self] in
                let speech = try? await OnDeviceTranscript.recognize(url, locale: locale)
                guard !Task.isCancelled else { return }
                self?.finishTranscription(key, speech ?? "", bytes)
            }
        } else if let recognizer {
            let request = SFSpeechURLRecognitionRequest(url: url)
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = false
            request.addsPunctuation = true
            recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
                guard result?.isFinal == true || error != nil else { return }
                let value = result?.isFinal == true ? result?.bestTranscription.formattedString ?? "" : ""
                Task { @MainActor in self?.finishTranscription(key, value, bytes) }
            }
        } else {
            fail("Speech recognition is unavailable.")
            return
        }
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(30))
            guard !Task.isCancelled, let self, self.generation == key, self.mode == .transcribing else { return }
            self.fail("Transcription timed out. Try recording again.")
        }
    }

    private func finishTranscription(_ key: UUID, _ value: String, _ bytes: Data) {
        guard generation == key, mode == .transcribing else { return }
        let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, clean.count <= 1000 else {
            fail("Speech could not be transcribed. Check the speech language, record again or type a comment.")
            return
        }
        transcript = clean
        audio = bytes
        mode = .ready
        timer?.cancel()
        removeTemporaryFile()
        recognition = nil
        localTask = nil
    }

    func play(_ data: Data, id: String) {
        let wasPlaying = playing == id
        stopPlaying()
        guard !wasPlaying, mode == .idle || mode == .ready else { return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
            let sound = try AVAudioPlayer(data: data)
            guard sound.play() else { throw Notice("Playback unavailable.") }
            player = sound
            playing = id
            playback = Task { [weak self] in
                try? await Task.sleep(for: .seconds(sound.duration + 0.2))
                if !Task.isCancelled { self?.stopPlaying() }
            }
        } catch {
            warning = "Could not play the recording."
            endSession()
        }
    }
    func stopPlaying() {
        playback?.cancel()
        player?.stop()
        if player != nil { endSession() }
        player = nil
        playing = nil
    }
    private func endSession() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    private func removeTemporaryFile() {
        if let current { try? FileManager.default.removeItem(at: current) }
        current = nil
    }
    func reset() {
        generation = UUID()
        timer?.cancel()
        installedLocale = nil
        localTask?.cancel()
        localTask = nil
        recognition?.cancel()
        recognition = nil
        recognizer = nil
        recorder?.stop()
        if recorder != nil { endSession() }
        recorder = nil
        removeTemporaryFile()
        stopPlaying()
        mode = .idle
        audio = nil
        transcript = ""
        seconds = 0
        warning = ""
    }
    private func fail(_ message: String) {
        reset()
        warning = message
    }
}
