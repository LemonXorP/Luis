import WebKit

final class TraceSink: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let name = body["name"] as? String,
              (name == "trace.json" || name.range(of: #"^frames/[0-9]{5}\.png$"#, options: .regularExpression) != nil)
        else { replyHandler(nil,"invalid trace file"); return }
        do {
            let dir = FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0].appendingPathComponent("FrameTrace")
            let file = dir.appendingPathComponent(name)
            try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true)
            if var json = body["json"] as? [String: Any], let web = message.webView {
                let rect = web.convert(web.bounds,to:nil)
                json["nativeViewport"] = [rect.minX,rect.minY,rect.width,rect.height]
                json["nativeScale"] = web.window?.screen.scale ?? UIScreen.main.scale
                try JSONSerialization.data(withJSONObject:json,options:[.sortedKeys]).write(to:file,options:.atomic)
            } else if let b64 = body["base64"] as? String, let data = Data(base64Encoded:b64) {
                try data.write(to:file,options:.atomic)
            } else { throw CocoaError(.fileWriteUnknown) }
            replyHandler("saved",nil)
        } catch {replyHandler(nil,error.localizedDescription)}
    }
}
