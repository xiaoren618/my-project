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
    private var voiceBoostEnabled = false

    var isActive: Bool {
        (audioPlayer?.isPlaying == true) || isSpeakingNative || synthesizer.isSpeaking
    }

    func setVoiceBoost(_ enabled: Bool) {
        voiceBoostEnabled = enabled
    }

    private override init() {
        super.init()
        synthesizer.delegate = self
    }

    func playBase64Audio(_ base64: String, rate: Float, volume: Float, sessionId: Int, voiceBoost: Bool? = nil) {
        stopInternal()
        currentSessionId = sessionId
        if let voiceBoost {
            voiceBoostEnabled = voiceBoost
        }
        AudioSessionManager.shared.activate()

        guard let rawData = Data(base64Encoded: base64), rawData.count >= 64 else {
            onEvent?([
                "type": "error",
                "sessionId": sessionId,
                "message": "音频数据为空或解码失败"
            ])
            return
        }

        let targetRms: Float = voiceBoostEnabled ? 0.19 : 0.15
        let preparedData = normalizeAudioDataIfPossible(rawData, targetRms: targetRms, maxGain: 4.5) ?? rawData

        do {
            let player = try AVAudioPlayer(data: preparedData)
            player.delegate = self
            player.enableRate = true
            player.rate = max(0.5, min(2.0, rate))
            player.volume = max(0.0, min(1.0, volume))
            player.prepareToPlay()
            audioPlayer = player

            if player.play() {
                NSLog("MoYunAudio playBase64Audio started session=%d duration=%.2f rawBytes=%d outBytes=%d boost=%d", sessionId, player.duration, rawData.count, preparedData.count, voiceBoostEnabled ? 1 : 0)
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

    private func normalizeAudioDataIfPossible(_ data: Data, targetRms: Float, maxGain: Float) -> Data? {
        let ext = isWavData(data) ? "wav" : "mp3"
        let tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("moyun-norm-\(UUID().uuidString).\(ext)")
        defer { try? FileManager.default.removeItem(at: tmpURL) }

        do {
            try data.write(to: tmpURL, options: .atomic)
            let audioFile = try AVAudioFile(forReading: tmpURL)
            let format = audioFile.processingFormat
            let frameCount = AVAudioFrameCount(audioFile.length)
            guard frameCount > 0, frameCount < 24_000 * 60 * 3 else { return nil }
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount) else { return nil }
            try audioFile.read(into: buffer)
            guard let channelData = buffer.floatChannelData else { return nil }

            let channels = Int(format.channelCount)
            let frames = Int(buffer.frameLength)
            guard channels > 0, frames > 100 else { return nil }

            var sumSq: Double = 0
            var activeCount: Int = 0
            for ch in 0..<channels {
                let ptr = channelData[ch]
                for i in 0..<frames {
                    let v = ptr[i]
                    let a = abs(v)
                    if a > 0.004 {
                        sumSq += Double(a * a)
                        activeCount += 1
                    }
                }
            }
            guard activeCount > 100 else { return nil }
            let activeRms = Float(sqrt(sumSq / Double(activeCount)))
            guard activeRms > 0.001 else { return nil }

            let gain = max(0.85, min(maxGain, targetRms / activeRms))
            if abs(gain - 1.0) < 0.08 {
                NSLog("MoYunAudio loudness ok rms=%.4f gain=1.00", activeRms)
                return nil
            }
            NSLog("MoYunAudio loudness normalized rms=%.4f -> target=%.4f gain=%.2fx", activeRms, targetRms, gain)

            let knee: Float = 0.88
            let headroom: Float = 0.08
            var pcm = Data(capacity: frames * channels * 2)
            for i in 0..<frames {
                for ch in 0..<channels {
                    var s = channelData[ch][i] * gain
                    let a = abs(s)
                    if a > knee {
                        let sign: Float = s < 0 ? -1.0 : 1.0
                        s = sign * (knee + headroom * tanh((a - knee) / headroom))
                    }
                    let clamped = max(-0.98, min(0.98, s))
                    var intSample = Int16(clamped * 32767.0).littleEndian
                    withUnsafeBytes(of: &intSample) { pcm.append(contentsOf: $0) }
                }
            }
            return buildWavData(pcm: pcm, sampleRate: UInt32(format.sampleRate), channels: UInt16(channels), bitsPerSample: 16)
        } catch {
            NSLog("MoYunAudio normalize skipped: %@", error.localizedDescription)
            return nil
        }
    }

    private func isWavData(_ data: Data) -> Bool {
        guard data.count >= 12 else { return false }
        let riff = String(bytes: data.prefix(4), encoding: .ascii)
        let wave = String(bytes: data.subdata(in: 8..<12), encoding: .ascii)
        return riff == "RIFF" && wave == "WAVE"
    }

    private func buildWavData(pcm: Data, sampleRate: UInt32, channels: UInt16, bitsPerSample: UInt16) -> Data {
        let blockAlign = channels * (bitsPerSample / 8)
        let byteRate = sampleRate * UInt32(blockAlign)
        let dataSize = UInt32(pcm.count)
        var out = Data(capacity: 44 + pcm.count)

        func appendU32(_ v: UInt32) {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
        }
        func appendU16(_ v: UInt16) {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
        }

        out.append(contentsOf: "RIFF".utf8)
        appendU32(36 + dataSize)
        out.append(contentsOf: "WAVE".utf8)
        out.append(contentsOf: "fmt ".utf8)
        appendU32(16)
        appendU16(1)
        appendU16(channels)
        appendU32(sampleRate)
        appendU32(byteRate)
        appendU16(blockAlign)
        appendU16(bitsPerSample)
        out.append(contentsOf: "data".utf8)
        appendU32(dataSize)
        out.append(pcm)
        return out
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
