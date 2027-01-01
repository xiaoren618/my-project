import AVFoundation
import Foundation

@MainActor
final class NativeAudioPlayer: NSObject {
    static let shared = NativeAudioPlayer()

    var onEvent: (([String: Any]) -> Void)?

    private var audioPlayer: AVAudioPlayer?
    private let synthesizer = AVSpeechSynthesizer()
    private var currentSessionId: Int = 0
    private var isSpeakingNative = false

    var isActive: Bool {
        (audioPlayer?.isPlaying == true) || isSpeakingNative || synthesizer.isSpeaking
    }

    private override init() {
        super.init()
        synthesizer.delegate = self
    }

    func playBase64Audio(_ base64: String, rate: Float, volume: Float, sessionId: Int) {
        stopInternal()
        currentSessionId = sessionId
        AudioSessionManager.shared.activate()

        guard let data = Data(base64Encoded: base64), data.count >= 64 else {
            onEvent?([
                "type": "error",
                "sessionId": sessionId,
                "message": "音频数据为空或解码失败"
            ])
            return
        }

        do {
            let player = try AVAudioPlayer(data: data)
            player.delegate = self
            player.enableRate = true
            player.rate = max(0.5, min(2.0, rate))
            player.volume = max(0.0, min(1.0, volume))
            player.prepareToPlay()
            audioPlayer = player

            if player.play() {
                NSLog("MoYunAudio playBase64Audio started session=%d duration=%.2f bytes=%d", sessionId, player.duration, data.count)
                onEvent?([
                    "type": "started",
                    "sessionId": sessionId,
                    "duration": max(0.1, player.duration)
                ])
            } else {
                NSLog("MoYunAudio playBase64Audio failed to start session=%d", sessionId)
                audioPlayer = nil
                onEvent?([
                    "type": "error",
                    "sessionId": sessionId,
                    "message": "AVAudioPlayer 启动失败"
                ])
            }
        } catch {
            NSLog("MoYunAudio playBase64Audio error session=%d: %@", sessionId, error.localizedDescription)
            audioPlayer = nil
            onEvent?([
                "type": "error",
                "sessionId": sessionId,
                "message": error.localizedDescription
            ])
        }
    }

    func speakText(_ text: String, lang: String, rate: Float, volume: Float, sessionId: Int) {
        stopInternal()
        currentSessionId = sessionId
        AudioSessionManager.shared.activate()

        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            onEvent?(["type": "ended", "sessionId": sessionId])
            return
        }

        let utterance = AVSpeechUtterance(string: trimmed)
        let preferredLang = lang.lowercased().hasPrefix("en") ? "en-US" : "zh-CN"
        utterance.voice = AVSpeechSynthesisVoice(language: preferredLang)
            ?? AVSpeechSynthesisVoice(language: preferredLang.hasPrefix("en") ? "en-GB" : "zh-TW")

        // Map 0.5x..2.0x to a natural iOS speech rate range
        let clamped = max(0.5, min(2.0, rate))
        let base = AVSpeechUtteranceDefaultSpeechRate
        let mapped = max(AVSpeechUtteranceMinimumSpeechRate, min(AVSpeechUtteranceMaximumSpeechRate, base * (0.65 + 0.35 * clamped)))
        utterance.rate = mapped
        utterance.volume = max(0.0, min(1.0, volume))

        isSpeakingNative = true
        NSLog("MoYunAudio speakText started session=%d lang=%@ len=%d", sessionId, preferredLang, trimmed.count)
        synthesizer.speak(utterance)

        let estimated = max(0.8, Double(trimmed.count) / (preferredLang.hasPrefix("en") ? 14.0 : 4.2) / Double(clamped))
        onEvent?([
            "type": "started",
            "sessionId": sessionId,
            "duration": estimated
        ])
    }

    func stop() {
        if currentSessionId > 0 || isActive {
            NSLog("MoYunAudio stop session=%d", currentSessionId)
        }
        currentSessionId = 0
        stopInternal()
    }

    func setVolume(_ volume: Float) {
        audioPlayer?.volume = max(0.0, min(1.0, volume))
    }

    func setRate(_ rate: Float) {
        if let player = audioPlayer {
            player.rate = max(0.5, min(2.0, rate))
        }
    }

    private func stopInternal() {
        if let player = audioPlayer {
            player.delegate = nil
            player.stop()
            audioPlayer = nil
        }
        if isSpeakingNative || synthesizer.isSpeaking {
            isSpeakingNative = false
            synthesizer.stopSpeaking(at: .immediate)
        }
    }
}

extension NativeAudioPlayer: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            let finishedSession = self.currentSessionId
            if self.audioPlayer === player {
                self.audioPlayer = nil
            }
            guard finishedSession > 0 else { return }
            self.onEvent?([
                "type": flag ? "ended" : "error",
                "sessionId": finishedSession
            ])
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            let finishedSession = self.currentSessionId
            if self.audioPlayer === player {
                self.audioPlayer = nil
            }
            guard finishedSession > 0 else { return }
            self.onEvent?([
                "type": "error",
                "sessionId": finishedSession,
                "message": error?.localizedDescription ?? "音频解码失败"
            ])
        }
    }
}

extension NativeAudioPlayer: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor [weak self] in
            guard let self, self.isSpeakingNative else { return }
            self.isSpeakingNative = false
            let finishedSession = self.currentSessionId
            guard finishedSession > 0 else { return }
            self.onEvent?([
                "type": "ended",
                "sessionId": finishedSession
            ])
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor [weak self] in
            self?.isSpeakingNative = false
        }
    }
}
