import AVKit
import UIKit

/// The control row's sheet (iOS ref §3.2–3.3): dark #1C1C1E, top corners 16, a 52×5 handle, at most 512
/// wide, no dim, cannot be swiped away; touches around it reach the call. The row is
/// `[lyd?] [vend kamera?] [video] [mikrofon] [læg på]` (`CallLayout.controls`).
@MainActor
final class ControlsSheet: UIView {
    struct Model: Equatable {
        var controls: [CallLayout.Control]
        var micOn: Bool
        var micAvailable: Bool
        var cameraOn: Bool
        var externalRoute: Bool
        var speakerOn: Bool
        /// The current output, for the audio button's icon: "speaker", "receiver" or "other".
        var output: String
    }

    var onAudio: (() -> Void)?
    var onFlip: (() -> Void)?
    var onVideo: (() -> Void)?
    var onMic: (() -> Void)?
    var onHangUp: (() -> Void)?

    private let strings: CallStrings
    private let row = UIStackView()
    private let audio: AudioRouteButton
    private let flip = CallButton(icon: "flip")
    private let video = CallButton(icon: "video")
    private let mic = CallButton(icon: "mic")
    private let hangUp = CallButton(icon: "hang_up", style: .danger)
    private var bottomInset: NSLayoutConstraint?
    private var drawn: (model: Model, width: CGFloat, compact: Bool)?

    init(strings: CallStrings) {
        self.strings = strings
        audio = AudioRouteButton(label: strings("audioRoute"))
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        backgroundColor = UIColor(red: 0x1C / 255, green: 0x1C / 255, blue: 0x1E / 255, alpha: 1)
        layer.cornerRadius = 16
        layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]

        let handle = UIView()
        handle.translatesAutoresizingMaskIntoConstraints = false
        handle.backgroundColor = UIColor(red: 0x78 / 255, green: 0x78 / 255, blue: 0x80 / 255, alpha: 0.36)
        handle.layer.cornerRadius = 2.5
        handle.isAccessibilityElement = false
        addSubview(handle)

        row.translatesAutoresizingMaskIntoConstraints = false
        row.axis = .horizontal
        row.alignment = .center
        addSubview(row)

        audio.button.addTarget(self, action: #selector(audioTapped), for: .touchUpInside)
        flip.addTarget(self, action: #selector(flipTapped), for: .touchUpInside)
        video.addTarget(self, action: #selector(videoTapped), for: .touchUpInside)
        mic.addTarget(self, action: #selector(micTapped), for: .touchUpInside)
        hangUp.addTarget(self, action: #selector(hangUpTapped), for: .touchUpInside)
        flip.accessibilityLabel = strings("flipCamera")
        hangUp.accessibilityLabel = strings("hangUp")

        let b = row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -30)
        bottomInset = b
        NSLayoutConstraint.activate([
            handle.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            handle.centerXAnchor.constraint(equalTo: centerXAnchor),
            handle.widthAnchor.constraint(equalToConstant: 52),
            handle.heightAnchor.constraint(equalToConstant: 5),
            row.topAnchor.constraint(equalTo: handle.bottomAnchor, constant: 12),
            row.centerXAnchor.constraint(equalTo: centerXAnchor),
            row.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 8),
            b,
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// The row sits max(safe bottom + 14, 30) above the screen's bottom.
    func setSafeBottom(_ inset: CGFloat) {
        bottomInset?.constant = -max(inset + 14, 30)
    }

    func render(_ m: Model, width: CGFloat, compact: Bool) {
        if let d = drawn, d.model == m, d.width == width, d.compact == compact { return }
        drawn = (m, width, compact)
        let size = CGFloat(CallLayout.buttonSize(count: m.controls.count, compactWidth: compact))
        row.spacing = CGFloat(CallLayout.buttonSpacing(width: Double(width)))
        let views: [UIView] = m.controls.map { c in
            switch c {
            case .audio: return audio
            case .flip: return flip
            case .video: return video
            case .mic: return mic
            case .hangUp: return hangUp
            }
        }
        if row.arrangedSubviews != views {
            for v in row.arrangedSubviews { row.removeArrangedSubview(v); v.removeFromSuperview() }
            for v in views { row.addArrangedSubview(v) }
        }
        for b in [flip, video, mic, hangUp] { b.diameter = size }
        audio.render(diameter: size, external: m.externalRoute, speakerOn: m.speakerOn, output: m.output)
        audio.accessibilityValue = strings(m.speakerOn ? "speakerOn" : "speakerOff")

        // Selected (white) means off, as the slash icon says.
        video.isOn = !m.cameraOn
        video.setIcon(m.cameraOn ? "video" : "video_off")
        video.accessibilityLabel = strings(m.cameraOn ? "cameraOff" : "cameraOn")
        if m.micAvailable {
            mic.isOn = !m.micOn
            mic.looksDisabled = false
            mic.setIcon(m.micOn ? "mic" : "mic_off")
            mic.accessibilityLabel = strings(m.micOn ? "micOff" : "micOn")
        } else {
            mic.isOn = false
            mic.looksDisabled = true
            mic.setIcon("mic_off")
            mic.accessibilityLabel = strings("noMicrophone")
        }
    }

    /// The phone turned: the circles turn so their icons stay upright (the row stays put).
    func rotateIcons(_ t: CGAffineTransform) {
        for b in [flip, video, mic, hangUp, audio.button] { b.transform = t }
    }

    @objc private func audioTapped() { onAudio?() }
    @objc private func flipTapped() { onFlip?() }
    @objc private func videoTapped() { onVideo?() }
    @objc private func micTapped() { onMic?() }
    @objc private func hangUpTapped() { onHangUp?() }
}

/// The audio button. With an external route (a headset, AirPods, a car) it is the system route picker
/// with a 12 pt down-chevron and the current output's icon; without one, a speaker toggle.
@MainActor
final class AudioRouteButton: UIView {
    let button = CallButton(icon: "speaker")
    private let picker = AVRoutePickerView()
    private let triangle = UIImageView(image: CallIcons.image("chevron_down", size: 12))

    init(label: String) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        button.accessibilityLabel = label
        picker.accessibilityLabel = label
        // The picker takes the taps; its own glyph is hidden under ours.
        picker.tintColor = .clear
        picker.activeTintColor = .clear
        picker.prioritizesVideoDevices = false
        triangle.tintColor = .white
        triangle.isUserInteractionEnabled = false
        for v in [button, picker, triangle] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            addSubview(v)
        }
        NSLayoutConstraint.activate([
            button.topAnchor.constraint(equalTo: topAnchor),
            button.bottomAnchor.constraint(equalTo: bottomAnchor),
            button.leadingAnchor.constraint(equalTo: leadingAnchor),
            button.trailingAnchor.constraint(equalTo: trailingAnchor),
            picker.topAnchor.constraint(equalTo: topAnchor),
            picker.bottomAnchor.constraint(equalTo: bottomAnchor),
            picker.leadingAnchor.constraint(equalTo: leadingAnchor),
            picker.trailingAnchor.constraint(equalTo: trailingAnchor),
            triangle.centerXAnchor.constraint(equalTo: centerXAnchor),
            triangle.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -4),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func render(diameter: CGFloat, external: Bool, speakerOn: Bool, output: String) {
        button.diameter = diameter
        picker.isHidden = !external
        triangle.isHidden = !external
        button.isUserInteractionEnabled = !external
        if external {
            button.isOn = false
            button.setIcon(output == "speaker" ? "speaker" : output == "receiver" ? "earpiece" : "headset")
        } else {
            button.isOn = speakerOn
            button.setIcon("speaker")
        }
    }
}
