import Observation
import SwiftUI

/// What the composer holds, shared so the home screen's quick actions can drive it.
@Observable @MainActor
final class ComposerModel {
    enum Mode: Equatable { case chat, image, search }

    var text = ""
    var attachments: [PendingAttachment] = []
    var mode: Mode = .chat
    var showPhotos = false
    var showCamera = false
    var showFiles = false
    var showTools = false
    var notice: String?
    /// Bumped to pull focus into the text field.
    var focusTick = 0

    var isExpanded: Bool { mode != .chat || !attachments.isEmpty || text.contains("\n") || text.count > 38 }

    func reset() {
        text = ""
        attachments = []
        mode = .chat
        notice = nil
    }
}
