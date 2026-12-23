import Photos
import SwiftUI
import UniformTypeIdentifiers

private struct DownloadFile: FileDocument {
    static let readableContentTypes: [UTType] = [.pdf, .jpeg]
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        data = bytes
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

struct StoryDownloads: View {
    let story: Story
    let article: ArticleBody?
    let link: URL?
    @Environment(NewsStore.self) private var store
    @State private var working = false
    @State private var message: String?
    @State private var document: DownloadFile?
    @State private var type: UTType = .pdf
    @State private var exporting = false
    @State private var pictureIndex = 0

    private var photos: [String] {
        guard let story = story.reviewed(now: Date()) else { return [] }
        if story.author != nil {
            return (story.pictures ?? []).map(\.url).filter {
                $0.hasPrefix("/media/") && StoryVideo.validID(String($0.dropFirst(7)))
            }
        }
        guard let path = story.imageURL, path.wholeMatch(of: #//media/safe-[a-f0-9]{64}/#) != nil else { return [] }
        return [path]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text("Download").font(.headline)
                Spacer()
                if working { ProgressView().controlSize(.small) }
            }
            if photos.count > 1 {
                Picker("Photo", selection: $pictureIndex) {
                    ForEach(photos.indices, id: \.self) { index in Text("Photo \(index + 1)").tag(index) }
                }.pickerStyle(.segmented)
            }
            HStack {
                Button { savePDF() } label: {
                    Label("Save as PDF", systemImage: "doc.richtext").frame(maxWidth: .infinity)
                }.accessibilityIdentifier("share.pdf")
                if !photos.isEmpty {
                    Menu {
                        Button("Save to Photos", systemImage: "photo") { saveImage(toPhotos: true) }
                        Button("Save to Files", systemImage: "folder") { saveImage(toPhotos: false) }
                    } label: {
                        Label("Save image", systemImage: "photo").frame(maxWidth: .infinity)
                    }.accessibilityIdentifier("share.saveImage")
                }
            }.font(.subheadline.weight(.semibold)).buttonStyle(.bordered).controlSize(.large)
                .disabled(working)
            Text(message ?? "On-device copy with onAir and source credits. The PDF uses the original language.")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .fileExporter(isPresented: $exporting, document: document, contentType: type,
                      defaultFilename: type == .pdf ? "onAir report" : "onAir photo \(pictureIndex + 1)") { result in
            switch result {
            case .success: message = "Saved to Files."
            case .failure: message = "Couldn’t save to Files. Try again."
            }
            document = nil
        }
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            .task(id: article) {
                guard ShareDeviceCheck.requested(story.id), story.author == nil, story.owner == nil,
                      story.submittedBy == nil, let path = photos.first, let article,
                      let data = try? await loadPhoto(path) else { return }
                let credit = ExportText.credit(for: path, story: story)
                let report = ExportText(story: story, article: article, link: link)
                guard let jpeg = try? await StoryRenderer.image(data, credit: credit),
                      let pdf = try? await StoryRenderer.pdf(report, cover: data, photoCredit: credit),
                      let provider = CGDataProvider(data: pdf as CFData),
                      let document = CGPDFDocument(provider), !Task.isCancelled else { return }
                let reportStats = ["time": NewsDate.full.string(from: Date()), "id": story.id, "publisher": report.byline,
                                   "paragraphs": String(article.paragraphs.count), "imageBytes": String(jpeg.count),
                                   "attributed": String(!credit.isEmpty), "pages": String(document.numberOfPages),
                                   "pdfBytes": String(pdf.count)]
                let destination = URL.cachesDirectory.appendingPathComponent("onAir-download-check.json")
                try? JSONEncoder().encode(reportStats).write(to: destination, options: [.atomic, .completeFileProtection])
            }
        #endif
    }

    private func loadPhoto(_ path: String) async throws -> Data {
        guard photos.contains(path), let url = URL(string: path, relativeTo: store.api.base)?.absoluteURL else {
            throw URLError(.badURL)
        }
        if store.readOnly { return try await store.cloudPhoto(url) }
        if DistributionPolicy.isPublic { return try await store.api.publicMedia(url, reload: false) }
        #if DEBUG && NEWSMAN_DEVICE && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            if PhonePreview.paired.matches(url) {
                do { return try await store.api.pairedMedia(url) }
                catch {
                    guard path.hasPrefix("/media/safe-"), store.api.automaticCloud else { throw error }
                    return try await store.cloudPhoto(url)
                }
            }
        #endif
        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: url), delegate: store.api)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url,
              path.hasPrefix("/media/safe-") ? PublisherPhoto.matches(data, path: path) : true
        else { throw URLError(.badServerResponse) }
        return data
    }

    private func savePDF() {
        guard DistributionPolicy.canExport(story) else { return }
        guard !working else { return }
        working = true
        message = "Preparing the report…"
        Task {
            defer { working = false }
            let report = ExportText(story: story, article: article, link: link)
            var cover: Data?
            if let path = photos.first {
                cover = try? await loadPhoto(path)
            }
            let credit = photos.first.map { ExportText.credit(for: $0, story: story) }
            do {
                let bytes = try await StoryRenderer.pdf(report, cover: cover, photoCredit: credit)
                export(bytes, as: .pdf)
            } catch { message = "Couldn’t prepare this PDF. Try again." }
        }
    }

    private func saveImage(toPhotos: Bool) {
        guard DistributionPolicy.canExport(story) else { return }
        guard !working, photos.indices.contains(pictureIndex) else { return }
        let path = photos[pictureIndex]
        working = true
        message = "Preparing a credited copy…"
        Task {
            defer { working = false }
            do {
                let bytes = try await StoryRenderer.image(loadPhoto(path), credit: ExportText.credit(for: path, story: story))
                if !toPhotos { export(bytes, as: .jpeg); return }
                let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
                guard status == .authorized || status == .limited else {
                    message = "Allow onAir to add photos in Settings, or save this image to Files."
                    return
                }
                try await PHPhotoLibrary.shared().performChanges {
                    PHAssetCreationRequest.forAsset().addResource(with: .photo, data: bytes, options: nil)
                }
                message = "Saved to Photos."
            } catch { message = "Couldn’t save this image. Try again." }
        }
    }

    private func export(_ bytes: Data, as format: UTType) {
        guard DistributionPolicy.canExport(story) else { return }
        type = format
        document = DownloadFile(data: bytes)
        message = nil
        exporting = true
    }
}
