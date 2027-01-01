import AVFoundation
import Foundation

@MainActor
final class AudioSessionManager {
    static let shared = AudioSessionManager()

    private var observersInstalled = false
    private var shouldResumeAfterInterruption = false

    private init() {}

    func configure() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(
                .playback,
                mode: .spokenAudio,
                options: [.allowBluetoothA2DP, .allowAirPlay]
            )
            try session.setActive(true, options: [])
        } catch {
            NSLog("MoYunAudio AVAudioSession configure failed: \(error.localizedDescription)")
        }
        installObserversIfNeeded()
    }

    func activate() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(true, options: [])
        } catch {
            NSLog("MoYunAudio AVAudioSession activate failed: \(error.localizedDescription)")
        }
    }

    private func installObserversIfNeeded() {
        guard !observersInstalled else { return }
        observersInstalled = true

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            Task { @MainActor [weak self] in
                self?.handleInterruption(notification)
            }
        }

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            Task { @MainActor [weak self] in
                self?.handleRouteChange(notification)
            }
        }
    }

    private func handleInterruption(_ notification: Notification) {
        guard
            let userInfo = notification.userInfo,
            let rawType = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: rawType)
        else { return }

        switch type {
        case .began:
            if let rawReason = userInfo[AVAudioSessionInterruptionReasonKey] as? UInt,
               AVAudioSession.InterruptionReason(rawValue: rawReason) == .appWasSuspended {
                NSLog("MoYunAudio ignoring appWasSuspended interruption")
                return
            }
            guard NativeAudioPlayer.shared.isActive else {
                NSLog("MoYunAudio ignoring non-active interruption")
                return
            }
            shouldResumeAfterInterruption = NativePlaybackStore.shared.snapshot.isPlaying
            NSLog("MoYunAudio interruption began; pausing playback (shouldResume=%d)", shouldResumeAfterInterruption ? 1 : 0)
            NativePlaybackStore.shared.sendCommand(type: "pause")
        case .ended:
            let rawOptions = (userInfo[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0
            let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions)
            if shouldResumeAfterInterruption && options.contains(.shouldResume) {
                activate()
                NativePlaybackStore.shared.sendCommand(type: "play")
            }
            shouldResumeAfterInterruption = false
        @unknown default:
            break
        }
    }

    private func handleRouteChange(_ notification: Notification) {
        guard
            let userInfo = notification.userInfo,
            let rawReason = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
            let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
        else { return }

        if reason == .oldDeviceUnavailable {
            NativePlaybackStore.shared.sendCommand(type: "pause")
        }
    }
}
