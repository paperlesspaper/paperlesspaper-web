import UIKit

class ShareViewController: UIViewController {
    let APP_GROUP_ID = "group.de.wirewire.wirewire.shareextension"
    let APP_URL_SCHEME = "de.wirewire.wirewire"

    override public func viewDidLoad() {
        super.viewDidLoad()

        guard let items = extensionContext?.inputItems as? [NSExtensionItem],
              !items.isEmpty, let directory = sharedFilesDirectory() else {
            exit()
            return
        }

        Task {
            let shareData = await ShareAttachmentLoader(directory: directory).load(items)
            let userDefaults = UserDefaults(suiteName: APP_GROUP_ID)
            userDefaults?.set(shareData, forKey: "share-target-data")
            userDefaults?.synchronize()

            openURL(URL(string: "\(APP_URL_SCHEME)://share")!)
        }
    }

    private func sharedFilesDirectory() -> URL? {
        guard let containerUrl = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: APP_GROUP_ID) else {
            return nil
        }

        let directory = containerUrl.appendingPathComponent("SharedFiles", isDirectory: true)

        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: nil)
            return directory
        } catch {
            NSLog("ShareTarget: Failed to create shared files directory: \(error.localizedDescription)")
            return nil
        }
    }

    private func openURL(_ url: URL) {
        var responder: UIResponder? = self
        while responder != nil {
            if let application = responder as? UIApplication {
                application.open(url, options: [:]) { _ in
                    self.exit()
                }
                return
            }
            responder = responder?.next
        }

        exit()
    }

    private func exit() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
}
