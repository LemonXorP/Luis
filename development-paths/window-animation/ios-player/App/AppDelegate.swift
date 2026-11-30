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
    private let routeSelector = UISegmentedControl(items: ["杏栗小窗", "全身 VTuber"])
    private var entry: URL {
        if routeSelector.selectedSegmentIndex == 1 {
            return URL(string: "apricot://player/fullbody-vtuber/index.html")!
        }
        var url = URLComponents(string: "apricot://player/skeletal-player/index.html")!
        let arguments = ProcessInfo.processInfo.arguments
        if let mode = ["on", "off"].first(where: { arguments.contains("-vtuber-" + $0) }) {
            url.queryItems = [URLQueryItem(name: "vtuber", value: mode)]
        }
        return url.url!
    }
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
        if (location.pathname === '/skeletal-player/index.html') {
            const projectBar = document.querySelector('.topbar');
            if (projectBar) projectBar.hidden = true;
        }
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
        routeSelector.accessibilityIdentifier = "playerRoutes"
        routeSelector.selectedSegmentIndex = ProcessInfo.processInfo.arguments.contains("-fullbody") ? 1 : 0
        routeSelector.overrideUserInterfaceStyle = .light
        routeSelector.addTarget(self, action: #selector(loadRoute), for: .valueChanged)
        routeSelector.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(routeSelector)
        view.addSubview(webView)
        let area = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            routeSelector.topAnchor.constraint(equalTo: area.topAnchor, constant: 4),
            routeSelector.centerXAnchor.constraint(equalTo: area.centerXAnchor),
            routeSelector.leadingAnchor.constraint(greaterThanOrEqualTo: area.leadingAnchor, constant: 12),
            webView.leadingAnchor.constraint(equalTo: area.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: area.trailingAnchor),
            webView.topAnchor.constraint(equalTo: routeSelector.bottomAnchor, constant: 6),
            webView.bottomAnchor.constraint(equalTo: area.bottomAnchor)
        ])
        loadRoute()
    }

    @objc private func loadRoute() {
        webView.load(URLRequest(url: entry))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.scheme == "apricot" && url?.host == "player" ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadRoute()
    }
}
