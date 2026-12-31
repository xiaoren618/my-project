#if ENABLE_CARPLAY
import CarPlay
import Foundation
import UIKit

final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate, CPNowPlayingTemplateObserver {
    private var interfaceController: CPInterfaceController?
    private var libraryTemplate: CPListTemplate?
    private var chaptersTemplate: CPListTemplate?

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        self.interfaceController = interfaceController

        let nowPlaying = CPNowPlayingTemplate.shared
        nowPlaying.isUpNextButtonEnabled = true
        nowPlaying.isAlbumArtistButtonEnabled = false
        nowPlaying.add(self)

        if #available(iOS 17.0, *) {
            let rateButton = CPNowPlayingPlaybackRateButton { _ in
                Task { @MainActor in
                    _ = NativePlaybackStore.shared.cyclePlaybackRate()
                }
            }
            nowPlaying.updateNowPlayingButtons([rateButton])
        } else if let speedIcon = UIImage(systemName: "speedometer") {
            let rateButton = CPNowPlayingImageButton(image: speedIcon) { _ in
                Task { @MainActor in
                    _ = NativePlaybackStore.shared.cyclePlaybackRate()
                }
            }
            nowPlaying.updateNowPlayingButtons([rateButton])
        }

        let library = CPListTemplate(title: "书架", sections: [])
        library.tabTitle = "书架"
        library.tabImage = UIImage(systemName: "books.vertical")
        self.libraryTemplate = library

        let chapters = CPListTemplate(title: "章节", sections: [])
        chapters.tabTitle = "章节"
        chapters.tabImage = UIImage(systemName: "list.bullet")
        self.chaptersTemplate = chapters

        let tabBar = CPTabBarTemplate(templates: [library, chapters])
        interfaceController.setRootTemplate(tabBar, animated: true, completion: nil)

        Task { @MainActor in
            NativePlaybackStore.shared.onLibraryChanged = { [weak self] in
                self?.reloadTemplates()
            }
            NativePlaybackStore.shared.onSnapshotChanged = { [weak self] in
                self?.reloadChaptersTemplate()
            }
            self.reloadTemplates()
        }
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnectInterfaceController interfaceController: CPInterfaceController
    ) {
        CPNowPlayingTemplate.shared.remove(self)
        self.interfaceController = nil
        self.libraryTemplate = nil
        self.chaptersTemplate = nil
        Task { @MainActor in
            NativePlaybackStore.shared.onLibraryChanged = nil
            NativePlaybackStore.shared.onSnapshotChanged = nil
        }
    }

    func nowPlayingTemplateUpNextButtonTapped(_ nowPlayingTemplate: CPNowPlayingTemplate) {
        guard let chapters = chaptersTemplate else { return }
        interfaceController?.pushTemplate(chapters, animated: true, completion: nil)
    }

    @MainActor
    private func reloadTemplates() {
        reloadLibraryTemplate()
        reloadChaptersTemplate()
    }

    @MainActor
    private func reloadLibraryTemplate() {
        guard let library = libraryTemplate else { return }
        let store = NativePlaybackStore.shared

        let items: [CPListItem] = store.books.map { book in
            let detail = "\(book.type == "audio" ? "有声音频" : "文本听书") · \(book.chapterIndex + 1)/\(max(1, book.chapterCount)) 章"
            let item = CPListItem(text: book.title, detailText: detail)
            item.isPlaying = (book.id == store.activeBookId && store.snapshot.isPlaying)
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    AudioSessionManager.shared.activate()
                    NativePlaybackStore.shared.sendCommand(
                        type: "selectBook",
                        extra: ["bookId": book.id, "autoPlay": true]
                    )
                    self?.interfaceController?.pushTemplate(
                        CPNowPlayingTemplate.shared,
                        animated: true,
                        completion: nil
                    )
                }
                completion()
            }
            return item
        }

        if items.isEmpty {
            library.updateSections([CPListSection(items: [CPListItem(text: "暂无书籍", detailText: "请在 iPhone 上打开墨韵听书导入")])])
        } else {
            library.updateSections([CPListSection(items: items)])
        }
    }

    @MainActor
    private func reloadChaptersTemplate() {
        guard let chapters = chaptersTemplate else { return }
        let store = NativePlaybackStore.shared

        let items: [CPListItem] = store.chapters.map { chapter in
            let isCurrent = chapter.index == store.snapshot.chapterIndex
            let item = CPListItem(
                text: chapter.title,
                detailText: isCurrent ? (store.snapshot.isPlaying ? "正在播放" : "当前章节") : nil
            )
            item.isPlaying = isCurrent && store.snapshot.isPlaying
            item.handler = { [weak self] _, completion in
                Task { @MainActor in
                    AudioSessionManager.shared.activate()
                    NativePlaybackStore.shared.sendCommand(
                        type: "selectChapter",
                        extra: ["chapterIndex": chapter.index, "autoPlay": true]
                    )
                    self?.interfaceController?.pushTemplate(
                        CPNowPlayingTemplate.shared,
                        animated: true,
                        completion: nil
                    )
                }
                completion()
            }
            return item
        }

        if items.isEmpty {
            chapters.updateSections([CPListSection(items: [CPListItem(text: "暂无章节", detailText: "请先在书架选择一本书")])])
        } else {
            chapters.updateSections([CPListSection(items: items)])
        }
    }
}
#endif
