import Foundation

/// The 1:1 screen's sizes and its control row (iOS ref §2.4, §3.2), in pt.
enum CallLayout {
    enum Control: Equatable { case audio, flip, video, mic, hangUp }

    /// `[lyd?] [vend kamera?] [video] [mikrofon] [læg på]`: flip only before connect with the camera on.
    static func controls(audioVisible: Bool, cameraOn: Bool, connected: Bool) -> [Control] {
        var row: [Control] = []
        if audioVisible { row.append(.audio) }
        if cameraOn && !connected { row.append(.flip) }
        return row + [.video, .mic, .hangUp]
    }

    /// 56, or 48 when more than four show in a compact width.
    static func buttonSize(count: Int, compactWidth: Bool) -> Double { count > 4 && compactWidth ? 48 : 56 }

    /// 16 apart, 12 on a screen under 375 wide.
    static func buttonSpacing(width: Double) -> Double { width < 375 ? 12 : 16 }

    /// The incoming buttons' bottom margin: 23 at a 667 tall screen to 41 at 932, linear, clamped.
    static func incomingBottomMargin(screenHeight: Double) -> Double {
        let t = min(1, max(0, (screenHeight - 667) / (932 - 667)))
        return 23 + t * (41 - 23)
    }
}
