import Foundation
import UniformTypeIdentifiers

// Exercise the extension with real item providers, without a host app or an app group.
@main
struct ShareTargetFixture {
    static func main() async throws {
        let directory = URL(fileURLWithPath: CommandLine.arguments[1])
        let jpeg = URL(fileURLWithPath: CommandLine.arguments[2])
        let png = directory.appendingPathComponent("no extension")
        let data = try Data(contentsOf: png)

        let caption = NSExtensionItem()
        caption.attachments = [NSItemProvider(object: "Photo caption" as NSString)]

        let mixed = NSItemProvider(object: URL(string: "https://example.org/photo")! as NSURL)
        mixed.registerObject("Alternate text" as NSString, visibility: .all)
        mixed.registerFileRepresentation(forTypeIdentifier: UTType.jpeg.identifier, fileOptions: [], visibility: .all) { finish in
            finish(jpeg, false, nil)
            return nil
        }

        let bytes = NSItemProvider()
        bytes.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { finish in
            finish(data, nil)
            return nil
        }

        let fallback = NSItemProvider(object: jpeg as NSURL)
        fallback.registerDataRepresentation(forTypeIdentifier: UTType.jpeg.identifier, visibility: .all) { finish in
            finish(nil, CocoaError(.fileReadUnknown))
            return nil
        }

        let generic = NSItemProvider()
        generic.registerFileRepresentation(forTypeIdentifier: UTType.data.identifier, fileOptions: [], visibility: .all) { finish in
            finish(jpeg, false, nil)
            return nil
        }

        let photos = NSExtensionItem()
        photos.attachments = [
            mixed,
            NSItemProvider(object: png as NSURL),
            fallback,
            bytes,
            generic,
            NSItemProvider(object: URL(string: "https://example.org/link.jpg")! as NSURL)
        ]

        let payload = await ShareAttachmentLoader(directory: directory).load([caption, photos])
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: payload))
    }
}
