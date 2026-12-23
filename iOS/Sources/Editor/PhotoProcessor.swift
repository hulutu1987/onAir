import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum PhotoAspect: String, CaseIterable {
    case native = "Original"
    case wide = "16∶9"
    case normal = "4∶3"
    case square = "1∶1"
    case portrait = "3∶4"

    func ratio(_ source: CGSize) -> CGFloat {
        switch self {
        case .native: source.width / source.height
        case .wide: 16 / 9
        case .normal: 4 / 3
        case .square: 1
        case .portrait: 3 / 4
        }
    }
}

struct PhotoLook: Equatable {
    var turns = 0
    var brightness = 0.0
    var contrast = 1.0
    var saturation = 1.0
}

struct Crop: Equatable {
    var aspect = PhotoAspect.native
    var zoom: CGFloat = 1
    // Fractional position in the available margin, from top left to bottom right.
    var center = CGPoint(x: 0.5, y: 0.5)

    func rect(in size: CGSize) -> CGRect {
        let ratio = aspect.ratio(size)
        let width = min(size.width, size.height * ratio) / zoom
        let height = width / ratio
        return CGRect(
            x: (size.width - width) * center.x, y: (size.height - height) * center.y,
            width: width, height: height)
    }
}

/// Downsample before decoding and render a new pixel buffer to avoid embedding EXIF/GPS.
actor PhotoProcessor {
    static let shared = PhotoProcessor()
    private let context = CIContext(options: [.cacheIntermediates: false])

    func render(_ data: Data, look: PhotoLook, crop: Crop = Crop(), maxSize: Int) -> CGImage? {
        let options =
            [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maxSize,
            ] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options)
        else { return nil }
        var image = CIImage(cgImage: thumb)
        for _ in 0..<look.turns { image = image.oriented(.right) }
        image = image.applyingFilter(
            "CIColorControls",
            parameters: [
                kCIInputBrightnessKey: look.brightness, kCIInputContrastKey: look.contrast,
                kCIInputSaturationKey: look.saturation,
            ])
        var box = crop.rect(in: image.extent.size)
        box.origin.y = image.extent.height - box.maxY
        box = box.offsetBy(dx: image.extent.minX, dy: image.extent.minY)
        return context.createCGImage(image, from: box.integral.intersection(image.extent))
    }

    func jpeg(_ data: Data, look: PhotoLook, crop: Crop) -> Data? {
        for size in [2048, 1280] {
            guard let image = render(data, look: look, crop: crop, maxSize: size) else { return nil }
            for quality in [0.90, 0.78, 0.62] {
                let bytes = NSMutableData()
                guard
                    let destination = CGImageDestinationCreateWithData(
                        bytes, UTType.jpeg.identifier as CFString, 1, nil)
                else { return nil }
                let properties = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
                CGImageDestinationAddImage(destination, image, properties)
                if CGImageDestinationFinalize(destination), bytes.length <= 2_000_000 { return bytes as Data }
            }
        }
        return nil
    }
}
