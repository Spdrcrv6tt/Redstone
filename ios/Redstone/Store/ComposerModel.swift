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

    enum Picker { case photos, camera, files }

    /// Opens a picker from the "+" menu once the menu has finished closing: a presentation asked for while the menu
    /// is still animating away can be dropped. The pickers themselves are in AttachmentPickers.
    func open(_ picker: Picker) {
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(350))
            guard let self else { return }
            switch picker {
            case .photos: self.showPhotos = true
            case .camera: self.showCamera = true
            case .files: self.showFiles = true
            }
        }
    }

    func reset() {
        text = ""
        attachments = []
        mode = .chat
        notice = nil
        fieldID += 1
    }
}
