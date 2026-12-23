import PhotosUI
import SwiftUI

private struct PictureInput: Identifiable {
    let id = UUID()
    let position: Int?
    let data: Data
    let caption: String
}

private struct CropCanvas: View {
    let image: CGImage
    @Binding var crop: Crop
    @State private var anchor: CGPoint?

    var body: some View {
        let size = CGSize(width: image.width, height: image.height)
        let box = crop.rect(in: size)
        GeometryReader { proxy in
            let scale = min(proxy.size.width / box.width, proxy.size.height / box.height)
            Image(decorative: image, scale: 1)
                .resizable()
                .frame(width: size.width * scale, height: size.height * scale)
                .offset(x: -box.minX * scale, y: -box.minY * scale)
                .frame(width: box.width * scale, height: box.height * scale, alignment: .topLeading)
                .clipped()
                .contentShape(Rectangle())
                .overlay {
                    if anchor != nil {
                        Path { path in
                            let w = box.width * scale
                            let h = box.height * scale
                            for step: CGFloat in [1 / 3, 2 / 3] {
                                path.move(to: CGPoint(x: w * step, y: 0))
                                path.addLine(to: CGPoint(x: w * step, y: h))
                                path.move(to: CGPoint(x: 0, y: h * step))
                                path.addLine(to: CGPoint(x: w, y: h * step))
                            }
                        }.stroke(.white.opacity(0.7), lineWidth: 0.6).allowsHitTesting(false)
                    }
                }
                .gesture(
                    DragGesture(minimumDistance: 1).onChanged { value in
                        let initial = anchor ?? crop.center
                        anchor = initial
                        let dx = value.translation.width / max(1, (size.width - box.width) * scale)
                        let dy = value.translation.height / max(1, (size.height - box.height) * scale)
                        crop.center = CGPoint(
                            x: size.width - box.width < 1 ? 0.5 : min(1, max(0, initial.x - dx)),
                            y: size.height - box.height < 1 ? 0.5 : min(1, max(0, initial.y - dy)))
                    }.onEnded { _ in anchor = nil }
                )
                .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(Color.black)
        .accessibilityLabel("Crop preview. Zoom in, then drag to reframe.")
    }
}

private struct PictureEditor: View {
    let input: PictureInput
    let isFirst: Bool
    let apply: (DraftPicture, Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var preview: CGImage?
    @State private var look = PhotoLook()
    @State private var crop = Crop()
    @State private var caption = ""
    @State private var isCover = false
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    Group {
                        if let preview {
                            CropCanvas(image: preview, crop: $crop)
                        } else {
                            ProgressView().tint(.white)
                        }
                    }
                    .frame(maxWidth: .infinity).frame(height: 280)
                    .background(Color.black)
                    VStack(spacing: 14) {
                        Picker("Aspect ratio", selection: $crop.aspect) {
                            ForEach(PhotoAspect.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }.pickerStyle(.segmented)

                        HStack {
                            Button {
                                look.turns = (look.turns + 1) % 4
                                crop.center = CGPoint(x: 0.5, y: 0.5)
                            } label: {
                                Label("Rotate", systemImage: "rotate.right")
                            }
                            Spacer()
                            Text("Zoom and drag to crop").font(.caption).foregroundStyle(.secondary)
                            Spacer()
                            Button("Reset") {
                                crop = Crop()
                                look = PhotoLook()
                            }
                        }.font(.subheadline)

                        adjustment("Zoom", $crop.zoom, 1...4)
                        adjustment("Brightness", $look.brightness, -0.35...0.35)
                        adjustment("Contrast", $look.contrast, 0.5...1.5)
                        adjustment("Saturation", $look.saturation, 0...2)
                        Divider()
                        TextField("Caption and photo credit (optional)", text: $caption, axis: .vertical)
                            .lineLimit(1...4)
                        HStack {
                            Toggle("Use as cover", isOn: $isCover).disabled(isFirst)
                            Spacer()
                            Text("\(caption.count) / \(ComposerDraft.maximumCaption)")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(
                                    caption.count > ComposerDraft.maximumCaption ? Color.red : .secondary)
                        }.toggleStyle(.button)
                    }.padding(.horizontal, 20)
                }.padding(.bottom)
            }
            .disabled(busy)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Edit photo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button("Done") { Task { await commit() } }
                            .disabled(preview == nil || caption.count > ComposerDraft.maximumCaption)
                    }
                }
            }
            .interactiveDismissDisabled(busy)
            .alert("Couldn’t process this photo. Try a different one.", isPresented: $failed) {
                Button("OK") { if preview == nil { dismiss() } }
            }
            .onAppear {
                caption = input.caption
                isCover = isFirst
            }
            .task(id: look) {
                let state = look
                if preview != nil { try? await Task.sleep(for: .milliseconds(40)) }
                guard !Task.isCancelled else { return }
                let processed = await PhotoProcessor.shared.render(input.data, look: state, maxSize: 1024)
                guard !Task.isCancelled else { return }
                preview = processed
                failed = processed == nil
            }
        }
    }

    private func adjustment<V: BinaryFloatingPoint>(_ title: String, _ value: Binding<V>, _ range: ClosedRange<V>)
        -> some View
    where V.Stride: BinaryFloatingPoint {
        HStack(spacing: 12) {
            Text(title).font(.subheadline).frame(width: 88, alignment: .leading)
            Slider(value: value, in: range).accessibilityLabel(title)
            Text(String(format: "%.2f", Double(value.wrappedValue)))
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(width: 40)
        }
    }

    private func commit() async {
        busy = true
        defer { busy = false }
        let bytes: Data?
        if input.position != nil, look == PhotoLook(), crop == Crop() {
            bytes = input.data
        } else {
            bytes = await PhotoProcessor.shared.jpeg(input.data, look: look, crop: crop)
        }
        guard let bytes else {
            failed = true
            return
        }
        apply(DraftPicture(data: bytes, caption: caption.trimmingCharacters(in: .whitespacesAndNewlines)), isCover)
        dismiss()
    }
}

struct DraftPhotos: View {
    @Binding var pictures: [DraftPicture]
    @Binding var editing: Bool
    @State private var picker: PhotosPickerItem?
    @State private var edit: PictureInput?
    @State private var failed = false
    @State private var deleteID: UUID?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Photos").font(.headline)
                Text("\(pictures.count)/\(ComposerDraft.maximumPictures)").font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                Spacer()
                if pictures.count < ComposerDraft.maximumPictures {
                    PhotosPicker(selection: $picker, matching: .images) {
                        if picker == nil {
                            Label("Add photo", systemImage: "photo.badge.plus")
                        } else {
                            ProgressView()
                        }
                    }.disabled(picker != nil)
                }
            }
            if pictures.isEmpty {
                Text("The first photo is your cover. Use photos you own or have permission to publish.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else {
                HStack(spacing: 10) {
                    ForEach(Array(pictures.enumerated()), id: \.element.id) { index, picture in
                        Button {
                            edit = PictureInput(position: index, data: picture.data, caption: picture.caption)
                        } label: {
                            DraftThumbnail(picture: picture)
                                .overlay(alignment: .bottomLeading) {
                                    if index == 0 {
                                        Text("Cover").font(.caption2.bold()).foregroundStyle(.white)
                                            .padding(4).background(
                                                .black.opacity(0.65), in: RoundedRectangle(cornerRadius: 4))
                                    }
                                }
                        }
                        .frame(maxWidth: 96)
                        .accessibilityLabel("Edit photo \(index + 1)")
                        .overlay(alignment: .topTrailing) {
                            Button {
                                deleteID = picture.id
                            } label: {
                                Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                    .foregroundStyle(.white, .black.opacity(0.65)).padding(5)
                                    .frame(width: 40, height: 40, alignment: .topTrailing)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel("Remove photo \(index + 1)")
                        }
                    }
                }
            }
        }
        .onChange(of: picker != nil || edit != nil || deleteID != nil) { _, busy in editing = busy }
        .task(id: picker) {
            guard let picker else { return }
            defer { self.picker = nil }
            if let data = try? await picker.loadTransferable(type: Data.self) {
                edit = PictureInput(position: nil, data: data, caption: "")
            } else {
                failed = true
            }
        }
        .alert("Couldn’t load this photo. Try again.", isPresented: $failed) { Button("OK") {} }
        .confirmationDialog(
            "Remove this photo?", isPresented: Binding(get: { deleteID != nil }, set: { if !$0 { deleteID = nil } }),
            titleVisibility: .visible, presenting: deleteID
        ) { id in
            Button("Remove", role: .destructive) { pictures.removeAll { $0.id == id } }
            Button("Cancel", role: .cancel) {}
        }
        .sheet(item: $edit) { input in
            PictureEditor(input: input, isFirst: input.position == 0 || pictures.isEmpty) { picture, cover in
                if let index = input.position {
                    guard pictures.indices.contains(index) else { return }
                    pictures.remove(at: index)
                }
                pictures.insert(picture, at: cover ? 0 : input.position ?? pictures.count)
            }
        }
    }
}

private struct DraftThumbnail: View {
    let picture: DraftPicture
    @State private var image: CGImage?

    var body: some View {
        Color(uiColor: .secondarySystemBackground).aspectRatio(1, contentMode: .fit)
            .overlay {
                if let image { Image(decorative: image, scale: 1).resizable().scaledToFill() } else { ProgressView() }
            }
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .task(id: picture.id) {
                image = await PhotoProcessor.shared.render(picture.data, look: PhotoLook(), maxSize: 288)
            }
    }
}
