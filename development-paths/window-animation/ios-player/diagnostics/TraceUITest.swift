import XCTest

final class PlayerUITests: XCTestCase {
    func testTrace() throws { try performStrokes(velocity: .slow) }

    func testLongTrace() throws { try performStrokes(velocity: XCUIGestureVelocity(rawValue: 25)) }

    func testTraceVTuberOn() throws { try performStrokes(velocity: .slow, vtuber: "on") }
    func testTraceVTuberOff() throws { try performStrokes(velocity: .slow, vtuber: "off") }
    func testLongTraceVTuberOn() throws { try performStrokes(velocity: XCUIGestureVelocity(rawValue: 25), vtuber: "on") }
    func testLongTraceVTuberOff() throws { try performStrokes(velocity: XCUIGestureVelocity(rawValue: 25), vtuber: "off") }

    private func performStrokes(velocity: XCUIGestureVelocity, vtuber: String? = nil) throws {
        let app = XCUIApplication()
        if let vtuber { app.launchArguments.append("-vtuber-" + vtuber) }
        app.launch()
        let web = app.webViews.firstMatch
        func element(_ label:String) -> XCUIElement {
            web.descendants(matching:.any).matching(NSPredicate(format:"label == %@",label)).firstMatch
        }
        XCTAssertTrue(element("trace-ready").waitForExistence(timeout:25), app.debugDescription)
        let portrait=element("杏栗趴在窗沿，双手扶住窗沿")
        XCTAssertTrue(portrait.exists)
        let strokes:[(String,CGFloat,CGFloat,CGFloat)] = [
            ("head",0.48,0.31,0.14),("left",0.39,0.67,0.12),("right",0.63,0.67,-0.12)]
        for (zone,x,y,dx) in strokes {
            let p=portrait.coordinate(withNormalizedOffset:CGVector(dx:x,dy:y))
            let q=portrait.coordinate(withNormalizedOffset:CGVector(dx:x+dx,dy:y))
            print("native-stroke \(zone) \(Date().timeIntervalSince1970) \(portrait.frame) \(web.frame)")
            p.press(forDuration:0.5,thenDragTo:q,withVelocity:velocity,thenHoldForDuration:0.55)
            Thread.sleep(forTimeInterval:0.6)
        }
        XCTAssertTrue(element("trace-complete").waitForExistence(timeout:90), app.debugDescription)
    }
}
