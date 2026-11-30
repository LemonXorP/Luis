import XCTest

final class PlayerUITests: XCTestCase {
    private let app = XCUIApplication()

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func launchPlayer(vtuber: Bool = false) {
        app.launchArguments = ["-gesture-probe", vtuber ? "-vtuber-on" : "-vtuber-off"]
        app.launch()
    }

    private func element(_ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func waitForGesture(_ part: String) {
        let probe = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'apricot-probe' AND label CONTAINS %@", part)).firstMatch
        XCTAssertTrue(probe.waitForExistence(timeout: 10), "Missing rendered gesture: \(part). \(app.debugDescription)")
    }

    private func capture(_ name: String) {
        let snapshot = XCTAttachment(screenshot: app.screenshot())
        snapshot.name = name
        snapshot.lifetime = .keepAlways
        add(snapshot)
    }

    func testRealTouchesAndLayerPlayback() throws {
        launchPlayer()
        let portrait = element("杏栗趴在窗沿，双手扶住窗沿")
        XCTAssertTrue(portrait.waitForExistence(timeout: 25), app.debugDescription)
        waitForGesture("ready")
        capture("01-合成静息")
        let strokes: [(zone: String, x: CGFloat, y: CGFloat, dx: CGFloat)] = [
            ("head", 0.48, 0.31, 0.14),
            ("left", 0.39, 0.67, 0.12),
            ("right", 0.63, 0.67, -0.12),
        ]
        for stroke in strokes {
            let point = portrait.coordinate(withNormalizedOffset: CGVector(dx: stroke.x, dy: stroke.y))
            let end = portrait.coordinate(withNormalizedOffset: CGVector(dx: stroke.x + stroke.dx, dy: stroke.y))
            print("apricot-stroke-begin \(stroke.zone) \(Date().timeIntervalSince1970) \(portrait.frame)")
            point.press(forDuration: 0.5, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.55)
            waitForGesture(stroke.zone + "-press")
            waitForGesture(stroke.zone + "-drag")
            waitForGesture(stroke.zone + "-restored")
            print("apricot-stroke-end \(stroke.zone) \(Date().timeIntervalSince1970)")
        }
        for (title, description) in [("头发", "杏栗的头发图层"), ("脸部", "杏栗的脸部和五官图层")] {
            let control = element(title)
            XCTAssertTrue(control.exists, app.debugDescription)
            control.tap()
            XCTAssertTrue(element(description).waitForExistence(timeout: 5))
            capture(title + "单层")
        }
        element("合成").tap()
        XCTAssertTrue(portrait.waitForExistence(timeout: 5))
        element("播放").tap()
        let pause = element("暂停")
        XCTAssertTrue(pause.waitForExistence(timeout: 4))
        pause.tap()
        XCTAssertTrue(element("播放").waitForExistence(timeout: 4))
        element("复位到静息").tap()
        capture("04-松手回位")
    }

    func testAutonomousMotionOnlyWhenEnabled() throws {
        // Compare decoded portrait pixels. Screenshot-file metadata and host UI
        // are outside this test. The same test includes the static control.
        for enabled in [false, true] {
            launchPlayer(vtuber: enabled)
            waitForGesture("ready")
            let portrait = element("杏栗趴在窗沿，双手扶住窗沿")
            func pixels() throws -> Data {
                let data = try XCTUnwrap(portrait.screenshot().image.cgImage?.dataProvider?.data)
                return data as Data
            }
            let first = try pixels()
            var changed = false
            for _ in 0..<6 {
                Thread.sleep(forTimeInterval: 0.26)
                if try pixels() != first { changed = true; break }
            }
            XCTAssertEqual(changed, enabled, "Unexpected autonomous portrait movement")
            app.terminate()
        }
    }

    func testBundledComparisonPlays() throws {
        launchPlayer()
        waitForGesture("ready")
        let web = app.webViews.firstMatch
        let summary = element("看头发与脸部分层前后的原速对照")
        for _ in 0..<4 where !summary.isHittable { web.swipeUp() }
        XCTAssertTrue(summary.isHittable, app.debugDescription)
        summary.tap()
        let movie = web.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "相同触摸轨迹下，头发与脸部分层前后的角色及发梢局部对照")).firstMatch
        XCTAssertTrue(movie.waitForExistence(timeout: 5), app.debugDescription)
        if !movie.isHittable { web.swipeUp() }
        movie.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        waitForGesture("movie-decoded")
    }
}
