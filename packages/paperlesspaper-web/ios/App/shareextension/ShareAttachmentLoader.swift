import Foundation
import ImageIO
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#endif

struct ShareAttachmentLoader {
    let directory: URL

    func load(_ items: [NSExtensionItem]) async -> [String: Any] {
        var texts: [String] = []
        var files: [[String: String]] = []

        // Process one provider at a time to preserve selection order and bound memory use.
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            if let image = await loadImage(provider) {
                files.append(image)
            } else if let url = await object(NSURL.self, from: provider) as URL? {
                if url.isFileURL, let image = saveImage(url) {
                    files.append(image)
                } else {
                    texts.append(url.absoluteString)
                }
            } else if let text = await object(NSString.self, from: provider) {
                texts.append(text as String)
            } else if let type = provider.registeredContentTypes.first(where: isOtherFile),
                      let file = await loadFile(provider, type: type) {
                files.append(file)
            }
        }

        return ["title": items.first?.attributedTitle?.string ?? "", "texts": texts, "files": files]
    }

    private func isOtherFile(_ type: UTType) -> Bool {
        type.conforms(to: .data) && !type.conforms(to: .image) && !type.conforms(to: .url)
    }

    private func loadImage(_ provider: NSItemProvider) async -> [String: String]? {
        // A photo can also advertise a URL or caption. Prefer its actual image representations.
        let types = provider.registeredContentTypes.filter { $0.conforms(to: .image) }
        for type in types {
            if let file = await loadFile(provider, type: type) {
                return file
            }
        }
        #if canImport(UIKit)
        if !types.isEmpty, let image = await object(UIImage.self, from: provider) {
            return savePNG(image)
        }
        #endif
        return nil
    }

    private func object<T: NSItemProviderReading>(_ type: T.Type, from provider: NSItemProvider) async -> T? {
        guard provider.canLoadObject(ofClass: type) else { return nil }
        return await withCheckedContinuation { continuation in
            provider.loadObject(ofClass: type) { item, _ in
                continuation.resume(returning: item as? T)
            }
        }
    }

    private func loadFile(_ provider: NSItemProvider, type: UTType) async -> [String: String]? {
        await withCheckedContinuation { continuation in
            // Handles both data and file representations. The temporary URL expires on return.
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                let file = url.flatMap { url -> [String: String]? in
                    if type.conforms(to: .image) { return saveImage(url) }
                    // Some apps only advertise public.data for a photo.
                    if type == .data, let image = saveImage(url) { return image }
                    return copyFile(url, type: type)
                }
                continuation.resume(returning: file)
            }
        }
    }

    private func saveImage(_ url: URL) -> [String: String]? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }

        // Temporary files may lack an extension. Never classify a URL as a photo by name alone.
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              CGImageSourceGetCount(source) > 0,
              let identifier = CGImageSourceGetType(source),
              let type = UTType(identifier as String),
              type.conforms(to: .image) else { return nil }

        #if canImport(UIKit)
        // Keep the existing PNG conversion for formats the web editor may not decode.
        if type != .jpeg && type != .png, let image = UIImage(contentsOfFile: url.path) {
            return savePNG(image, source: url)
        }
        #endif
        return copyFile(url, type: type)
    }

    private func copyFile(_ url: URL, type: UTType) -> [String: String]? {
        saveFile(type: type, source: url) { destination in
            try FileManager.default.copyItem(at: url, to: destination)
        }
    }

    #if canImport(UIKit)
    private func savePNG(_ image: UIImage, source: URL? = nil) -> [String: String]? {
        guard let data = image.pngData() else { return nil }
        return saveFile(type: .png, source: source) { destination in
            try data.write(to: destination, options: .atomic)
        }
    }
    #endif

    private func saveFile(type: UTType, source: URL?, write: (URL) throws -> Void) -> [String: String]? {
        let baseName = source?.deletingPathExtension().lastPathComponent ?? "shared-image"
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let name = baseName.components(separatedBy: allowed.inverted).joined(separator: "-").prefix(50)
        let originalExtension = source?.pathExtension ?? ""
        let ext = type.preferredFilenameExtension ?? (originalExtension.isEmpty ? "dat" : originalExtension)
        let destination = directory.appendingPathComponent("\(name)-\(UUID().uuidString).\(ext)")
        do {
            try write(destination)
            return [
                "uri": destination.absoluteString,
                "name": destination.lastPathComponent,
                "mimeType": type.preferredMIMEType ?? "application/octet-stream"
            ]
        } catch {
            NSLog("ShareTarget: Failed to save shared file: \(error.localizedDescription)")
            return nil
        }
    }
}
