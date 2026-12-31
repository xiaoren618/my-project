import Combine
import Foundation

struct NativeBookSummary: Identifiable, Equatable {
    let id: String
    let title: String
    let author: String
    let type: String
    let chapterCount: Int
    let chapterIndex: Int
}

struct NativeChapterSummary: Identifiable, Equatable {
    var id: Int { index }
    let index: Int
    let title: String
}

struct NativePlaybackSnapshot: Equatable {
    var bookId: String = ""
    var bookTitle: String = "墨韵听书"
    var author: String = "未知作者"
    var chapterIndex: Int = 0
    var chapterTitle: String = "未选择章节"
    var isPlaying: Bool = false
    var playbackRate: Double = 1.0
    var skipSeconds: Int = 15
    var elapsed: Double = 0
    var duration: Double = 1
}

@MainActor
final class NativePlaybackStore: ObservableObject {
    static let shared = NativePlaybackStore()

    @Published private(set) var books: [NativeBookSummary] = []
    @Published private(set) var chapters: [NativeChapterSummary] = []
    @Published private(set) var activeBookId: String = ""
    @Published private(set) var snapshot: NativePlaybackSnapshot = NativePlaybackSnapshot()

    var commandHandler: (([String: Any]) -> Void)?
    var onLibraryChanged: (() -> Void)?
    var onSnapshotChanged: (() -> Void)?

    private init() {}

    func updateLibrary(books: [NativeBookSummary], activeBookId: String, chapters: [NativeChapterSummary]) {
        self.books = books
        self.activeBookId = activeBookId
        self.chapters = chapters
        onLibraryChanged?()
    }

    func updateNowPlaying(_ newSnapshot: NativePlaybackSnapshot) {
        self.snapshot = newSnapshot
        NowPlayingManager.shared.updateInfo(snapshot: newSnapshot)
        onSnapshotChanged?()
    }

    func sendCommand(type: String, extra: [String: Any] = [:]) {
        var payload = extra
        payload["type"] = type
        commandHandler?(payload)
    }

    func cyclePlaybackRate() -> Double {
        let steps: [Double] = [0.75, 1.0, 1.25, 1.5, 2.0]
        let current = snapshot.playbackRate
        let nextIndex = (steps.firstIndex(where: { abs($0 - current) < 0.05 }) ?? 1) + 1
        let nextRate = steps[nextIndex % steps.count]
        sendCommand(type: "setSpeed", extra: ["speed": nextRate])
        return nextRate
    }
}
