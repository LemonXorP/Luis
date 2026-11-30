import Foundation
import WebKit

// Serve one read-only bundle origin. WebKit can resolve relative ES modules,
// fetch(), images and byte ranges without opening a listening socket.
final class PlayerAssets: NSObject, WKURLSchemeHandler {
    private let root = Bundle.main.resourceURL!.appendingPathComponent("PlayerAssets", isDirectory: true)
    private let mimeTypes = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
        "mjs": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "json": "application/json", "png": "image/png", "jpg": "image/jpeg",
        "mp4": "video/mp4", "wav": "audio/wav"
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.scheme == "apricot", url.host == "player" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let parts = url.pathComponents.dropFirst()
        guard !parts.isEmpty, !parts.contains(".."), !parts.contains(".") else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let file = parts.reduce(root) { $0.appendingPathComponent($1) }.standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let mime = mimeTypes[file.pathExtension],
              let bytes = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            respond(task, url: url, status: 404, headers: [:], data: Data())
            return
        }
        var headers = ["Content-Type": mime, "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*"]
        if let header = task.request.value(forHTTPHeaderField: "Range") {
            guard let range = byteRange(header, length: bytes.count) else {
                headers["Content-Range"] = "bytes */\(bytes.count)"
                respond(task, url: url, status: 416, headers: headers, data: Data())
                return
            }
            headers["Content-Range"] = "bytes \(range.lowerBound)-\(range.upperBound - 1)/\(bytes.count)"
            respond(task, url: url, status: 206, headers: headers, data: bytes.subdata(in: range))
        } else {
            respond(task, url: url, status: 200, headers: headers, data: bytes)
        }
    }

    private func byteRange(_ header: String, length: Int) -> Range<Int>? {
        guard length > 0, header.hasPrefix("bytes=") else { return nil }
        let pair = header.dropFirst(6).split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard pair.count == 2 else { return nil }
        if pair[0].isEmpty {
            guard let count = Int(pair[1]), count > 0 else { return nil }
            return (length - min(count, length))..<length
        }
        guard let first = Int(pair[0]), first >= 0, first < length else { return nil }
        if pair[1].isEmpty { return first..<length }
        guard let last = Int(pair[1]), last >= first else { return nil }
        return first..<(min(last, length - 1) + 1)
    }

    private func respond(_ task: WKURLSchemeTask, url: URL, status: Int, headers: [String: String], data: Data) {
        var fields = headers
        fields["Content-Length"] = String(data.count)
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        if task.request.httpMethod != "HEAD", !data.isEmpty { task.didReceive(data) }
        task.didFinish()
    }

    // Reads and replies complete synchronously on the scheme callback queue.
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
