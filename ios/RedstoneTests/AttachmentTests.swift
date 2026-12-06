import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import Redstone

/// Files from the + menu: what turns into text for the model, what turns into a photo, and what's turned away.
@MainActor
final class AttachmentTests: XCTestCase {
    private func temp(_ name: String, _ data: Data) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
        return url
    }

    func testPDFAttachesAsItsText() async throws {
        let pdf = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792)).pdfData { ctx in
            ctx.beginPage()
            ("Quarterly budget: rent 1,200 and payroll 8,400." as NSString).draw(at: CGPoint(x: 72, y: 72), withAttributes: [.font: UIFont.systemFont(ofSize: 14)])
            ctx.beginPage()
            ("Page two says the launch moves to March." as NSString).draw(at: CGPoint(x: 72, y: 72), withAttributes: [.font: UIFont.systemFont(ofSize: 14)])
        }
        let result = await AttachmentIntake.files([try temp("Budget.pdf", pdf)])
        XCTAssertEqual(result.skipped, [])
        let a = try XCTUnwrap(result.attachments.first)
        XCTAssertEqual(a.kind, "text")
        XCTAssertEqual(a.name, "Budget.pdf")
        XCTAssertTrue(a.data.contains("payroll 8,400"), a.data)
        XCTAssertTrue(a.data.contains("launch moves to March"), a.data)
    }

    func testTextInOtherEncodings() {
        XCTAssertEqual(AttachmentIntake.text(from: Data("plain ünïcode".utf8), type: .plainText), "plain ünïcode")
        // Windows Latin (an old CSV): é is 0xE9, which isn't valid UTF-8.
        XCTAssertEqual(AttachmentIntake.text(from: Data([0x63, 0x61, 0x66, 0xE9, 0x2C, 0x34]), type: .commaSeparatedText), "café,4")
        let utf16 = "name,qty\nlimes,3".data(using: .utf16)!
        XCTAssertEqual(AttachmentIntake.text(from: utf16, type: .commaSeparatedText), "name,qty\nlimes,3")
        // Binary (NUL bytes) is not text.
        XCTAssertNil(AttachmentIntake.text(from: Data([0x00, 0x01, 0x02, 0xFF]), type: nil))
    }

    func testImageFileAttachesAsAPhotoAndBinaryIsNamed() async throws {
        let png = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).pngData { ctx in
            UIColor.red.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        }
        let result = await AttachmentIntake.files([try temp("Sketch.png", png), try temp("tool.bin", Data([0x00, 0x9F, 0x00, 0x01]))])
        XCTAssertEqual(result.attachments.map(\.kind), ["image"])
        XCTAssertEqual(result.attachments.first?.name, "Sketch.jpg")
        XCTAssertEqual(result.attachments.first?.mimeType, "image/jpeg")
        XCTAssertEqual(result.skipped, ["tool.bin"])
    }
}
