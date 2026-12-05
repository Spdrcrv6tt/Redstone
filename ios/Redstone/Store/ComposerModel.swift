import Observation
import SwiftUI

/// What the composer holds, shared so the home screen's quick starts can drive it.
@Observable @MainActor
final class ComposerModel {
    enum Mode: Equatable { case chat, image, search }

    var text = ""
    var attachments: [PendingAttachment] = []
    var mode: Mode = .chat
    var showPhotos = false
    var showCamera = false
    var showFiles = false
    var notice: String?
    /// Bumped to pull focus into the text field.
    var focusTick = 0
    /// Bumped on reset: a fresh text field, so a cleared one can't keep the height of what it held.
    var fieldID = 0

    func reset() {
        text = ""
        attachments = []
        mode = .chat
        notice = nil
        fieldID += 1
    }
}
