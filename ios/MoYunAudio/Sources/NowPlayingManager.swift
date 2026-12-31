import Foundation
import MediaPlayer
import UIKit

@MainActor
final class NowPlayingManager {
    static let shared = NowPlayingManager()

    private var commandsRegistered = false

    private init() {}

    func registerRemoteCommands() {
        guard !commandsRegistered else { return }
        commandsRegistered = true

        let center = MPRemoteCommandCenter.shared()

        center.playCommand.isEnabled = true
        center.playCommand.addTarget { _ in
            Task { @MainActor in
                AudioSessionManager.shared.activate()
                NativePlaybackStore.shared.sendCommand(type: "play")
            }
            return .success
        }

        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { _ in
            Task { @MainActor in
                NativePlaybackStore.shared.sendCommand(type: "pause")
            }
            return .success
        }

        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { _ in
            Task { @MainActor in
                NativePlaybackStore.shared.sendCommand(type: "toggle")
            }
            return .success
        }

        center.nextTrackCommand.isEnabled = true
        center.nextTrackCommand.addTarget { _ in
            Task { @MainActor in
                NativePlaybackStore.shared.sendCommand(type: "nextChapter")
            }
            return .success
        }

        center.previousTrackCommand.isEnabled = true
        center.previousTrackCommand.addTarget { _ in
            Task { @MainActor in
                NativePlaybackStore.shared.sendCommand(type: "prevChapter")
            }
            return .success
        }

        center.skipForwardCommand.isEnabled = true
        center.skipForwardCommand.preferredIntervals = [15]
        center.skipForwardCommand.addTarget { _ in
            Task { @MainActor in
                NativePlaybackStore.shared.sendCommand(type: "skipForward")
            }
            return .success
        }

        center.skipBackwardCommand.isEnabled = true
        center.skipBackwardCommand.preferredIntervals = [15]
        center.skipBackwardCommand.addTarget { _ in
            Task { @MainActor in
                NativePlaybackStore.shared.sendCommand(type: "skipBackward")
            }
            return .success
        }
    }

    func updateInfo(snapshot: NativePlaybackSnapshot) {
        let center = MPRemoteCommandCenter.shared()
        let interval = NSNumber(value: max(5, min(60, snapshot.skipSeconds)))
        center.skipForwardCommand.preferredIntervals = [interval]
        center.skipBackwardCommand.preferredIntervals = [interval]

        var info: [String: Any] = [
            MPMediaItemPropertyTitle: snapshot.chapterTitle,
            MPMediaItemPropertyArtist: snapshot.author,
            MPMediaItemPropertyAlbumTitle: snapshot.bookTitle,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, snapshot.elapsed),
            MPMediaItemPropertyPlaybackDuration: max(1, snapshot.duration),
            MPNowPlayingInfoPropertyPlaybackRate: snapshot.isPlaying ? snapshot.playbackRate : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: snapshot.playbackRate,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue
        ]

        if let artwork = loadAppArtwork() {
            info[MPMediaItemPropertyArtwork] = artwork
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func loadAppArtwork() -> MPMediaItemArtwork? {
        guard
            let webRoot = Bundle.main.url(forResource: "WebApp", withExtension: nil),
            let image = UIImage(contentsOfFile: webRoot.appendingPathComponent("icon-512.png").path)
        else { return nil }
        return MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }
}
