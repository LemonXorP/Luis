import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = PlayerViewController()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}

final class PlayerViewController: UIViewController, WKNavigationDelegate {
    private let entry: URL = {
        var url = URLComponents(string: "apricot://player/skeletal-player/index.html")!
        let arguments = ProcessInfo.processInfo.arguments
        if let mode = ["on", "off"].first(where: { arguments.contains("-vtuber-" + $0) }) {
            url.queryItems = [URLQueryItem(name: "vtuber", value: mode)]
        }
        return url.url!
    }()
    private var webView: WKWebView!

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.96, green: 0.95, blue: 0.93, alpha: 1)
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.setURLSchemeHandler(PlayerAssets(), forURLScheme: "apricot")
        // The packaging uses the same page as the website. Its project navigation
        // lives outside the offline package. Keep the character controls in view.
        let localLayout = """
        const projectBar = document.querySelector('.topbar');
        if (projectBar) projectBar.hidden = true;
        """
        configuration.userContentController.addUserScript(WKUserScript(
            source: localLayout, injectionTime: .atDocumentEnd, forMainFrameOnly: true
        ))
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-gesture-probe"),
           let url = Bundle.main.url(forResource: "gesture-probe", withExtension: "js"),
           let probe = try? String(contentsOf: url, encoding: .utf8) {
            configuration.userContentController.addUserScript(WKUserScript(
                source: probe, injectionTime: .atDocumentEnd, forMainFrameOnly: true
            ))
        }
        #endif

        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.accessibilityIdentifier = "apricotPlayer"
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = view.backgroundColor
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        let area = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: area.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: area.trailingAnchor),
            webView.topAnchor.constraint(equalTo: area.topAnchor),
            webView.bottomAnchor.constraint(equalTo: area.bottomAnchor)
        ])
        webView.load(URLRequest(url: entry))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.scheme == "apricot" && url?.host == "player" ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: entry))
    }
}
