import CoreText
import UIKit

enum StoryRenderer {
    private static let ink = UIColor(red: 0.07, green: 0.11, blue: 0.18, alpha: 1)
    private static let accent = UIColor(red: 0.81, green: 0.17, blue: 0.14, alpha: 1)
    private static let gray = UIColor(white: 0.33, alpha: 1)

    // Re-encode only the composited pixels. No original file, EXIF, location,
    // detachable annotations or uncredited image layer is written to disk.
    static func image(_ data: Data, credit: String) async throws -> Data {
        try credited(data, credit: credit)
    }

    private static func credited(_ data: Data, credit: String) throws -> Data {
        guard !credit.isEmpty, data.count <= 4 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2560
              ] as CFDictionary) else { throw URLError(.cannotDecodeContentData) }
        let bitmap = UIImage(cgImage: thumbnail)
        let size = bitmap.size
        guard size.width >= 64, size.height >= 64 else { throw URLError(.cannotDecodeContentData) }
        let font = UIFont.systemFont(ofSize: min(size.width / 30, size.height / 10), weight: .bold)
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.white]
        let text = ("onAir   /   " + credit) as NSString
        let padding = font.pointSize * 0.7
        let width = size.width - 2 * padding
        let textHeight = ceil(text.boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude),
                                                 options: [.usesLineFragmentOrigin, .usesFontLeading],
                                                 attributes: attributes, context: nil).height)
        let height = textHeight + 2 * padding
        let result = CGSize(width: size.width, height: max(size.height, height + size.height * 0.8))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: result, format: format).jpegData(withCompressionQuality: 0.94) { _ in
            ink.setFill()
            UIRectFill(CGRect(origin: .zero, size: result))
            bitmap.draw(at: .zero)
            ink.withAlphaComponent(0.79).setFill()
            UIRectFillUsingBlendMode(CGRect(x: 0, y: result.height - height, width: size.width, height: height), .normal)
            text.draw(with: CGRect(x: padding, y: result.height - height + padding, width: width, height: textHeight),
                      options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: attributes, context: nil)
        }
    }

    private static func content(_ report: ExportText) -> NSAttributedString {
        let result = NSMutableAttributedString()
        func line(_ value: String, _ size: CGFloat, _ weight: UIFont.Weight = .regular, _ color: UIColor = ink) {
            let style = NSMutableParagraphStyle()
            style.lineSpacing = size * 0.24
            style.paragraphSpacing = size * 0.8
            result.append(NSAttributedString(string: value + "\n", attributes: [
                .font: UIFont.systemFont(ofSize: size, weight: weight), .paragraphStyle: style, .foregroundColor: color,
            ]))
        }
        line(report.headline, 24, .bold)
        line(report.origin, 12, .medium, gray)
        if let note = report.correction { line("Editorial correction · " + note, 15, .bold, accent) }
        for body in report.lines { line(body, 14) }
        for credit in report.credits { line(credit, 11.5, .medium, gray) }
        return result
    }

    static func pdf(_ report: ExportText, cover: Data?, photoCredit: String?) async throws -> Data {
        let image: UIImage?
        if let cover, let photoCredit, let bytes = try? credited(cover, credit: photoCredit) {
            image = UIImage(data: bytes)
        } else { image = nil }
        let text = content(report)
        let frames = CTFramesetterCreateWithAttributedString(text)
        let page = CGRect(x: 0, y: 0, width: 595, height: 842)
        let printable = page.insetBy(dx: 40, dy: 68)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        let raster = UIGraphicsImageRenderer(bounds: page, format: format)
        var offset = 0
        let document = UIGraphicsPDFRenderer(bounds: page).pdfData { pdf in
            var number = 1
            while offset < text.length, !Task.isCancelled {
                let start = offset
                autoreleasepool {
                    // Merge the source, masthead and page into one bitmap before
                    // inserting it into the PDF. Save no unmarked media objects.
                    let bytes = raster.jpegData(withCompressionQuality: 0.91) { context in
                        UIColor.white.setFill()
                        UIRectFill(page)
                        accent.setFill()
                        UIRectFill(CGRect(x: 40, y: 52, width: printable.width, height: 2))
                        ("onAir" as NSString).draw(at: CGPoint(x: 40, y: 19), withAttributes: [
                            .font: UIFont.systemFont(ofSize: 21, weight: .black), .foregroundColor: ink,
                        ])
                        let stamp = ("onAir  /  " + report.byline) as NSString
                        let font = UIFont.systemFont(ofSize: min(12, 12 * 460 / max(1, stamp.size(withAttributes: [
                            .font: UIFont.systemFont(ofSize: 12, weight: .bold)
                        ]).width)), weight: .bold)
                        stamp.draw(at: CGPoint(x: 40, y: 797), withAttributes: [.font: font, .foregroundColor: ink])
                        ("\(number)" as NSString).draw(at: CGPoint(x: 526, y: 796), withAttributes: [
                            .font: UIFont.monospacedDigitSystemFont(ofSize: 13, weight: .semibold), .foregroundColor: gray,
                        ])
                        var body = printable
                        if number == 1, let image {
                            let factor = min(220 / image.size.height, printable.width / image.size.width)
                            let width = image.size.width * factor, height = image.size.height * factor
                            image.draw(in: CGRect(x: page.midX - width / 2, y: body.minY, width: width, height: height))
                            body.size.height -= height + 16
                        }
                        let cg = context.cgContext
                        cg.textMatrix = .identity
                        cg.translateBy(x: 0, y: page.height)
                        cg.scaleBy(x: 1, y: -1)
                        let frame = CTFramesetterCreateFrame(frames, CFRange(location: start, length: 0),
                                                              CGPath(rect: body, transform: nil), nil)
                        CTFrameDraw(frame, cg)
                        offset = start + CTFrameGetVisibleStringRange(frame).length
                    }
                    guard let rendered = UIImage(data: bytes) else { offset = start; return }
                    pdf.beginPage()
                    rendered.draw(in: page)
                }
                guard offset > start else { break }
                number += 1
            }
        }
        try Task.checkCancellation()
        guard offset >= text.length, !document.isEmpty else { throw URLError(.cannotCreateFile) }
        return document
    }
}
