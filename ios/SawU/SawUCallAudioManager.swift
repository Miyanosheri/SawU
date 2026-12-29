import AVFAudio
import CallKit
import Foundation

/// User-initiated CallKit call. No PushKit dependency.
final class SawUCallAudioManager: NSObject, CXProviderDelegate {
    var onPCM: ((Data, Double) -> Void)?
    var onState: ((String) -> Void)?

    private let provider: CXProvider
    private let controller = CXCallController()
    private let engine = AVAudioEngine()
    private let queue = DispatchQueue(label: "com.example.sawu.audio")
    private var callUUID: UUID?
    private var callRequested = false
    private var isMuted = false
    private var callActive = false
    private var tapInstalled = false
    private var sampleRate: Double = 48_000
    private var frameBuffer = Data()
    private let targetFrameBytes = 4096 * MemoryLayout<Float>.size // ~85 ms at 48 kHz

    override init() {
        let config = CXProviderConfiguration(localizedName: "SawU")
        config.supportsVideo = false
        config.maximumCallsPerCallGroup = 1
        config.maximumCallGroups = 1
        config.supportedHandleTypes = [.generic]
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(audioInterruption(_:)),
            name: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance())
    }

    func startUserInitiatedCall(handle: String = "SawU") {
        guard !callRequested else { return }
        callRequested = true
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
            DispatchQueue.main.async {
                guard let self else { return }
                guard granted else {
                    self.callRequested = false
                    self.onState?("microphonePermissionDenied")
                    return
                }
                guard self.callRequested, self.callUUID == nil else { return }
                do {
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.playAndRecord, mode: .voiceChat,
                        options: [.defaultToSpeaker, .allowBluetooth])
                    try session.setPreferredSampleRate(48_000)
                    try session.setPreferredIOBufferDuration(0.02)
                } catch {
                    self.callRequested = false
                    self.onState?("audioConfigurationFailed:\(error.localizedDescription)")
                    return
                }
                let id = UUID()
                self.callUUID = id
                let callHandle = CXHandle(type: .generic, value: String(handle.prefix(64)))
                let action = CXStartCallAction(call: id, handle: callHandle)
                self.controller.request(CXTransaction(action: action)) { [weak self] error in
                    guard let error else { return }
                    DispatchQueue.main.async {
                        self?.callUUID = nil
                        self?.callRequested = false
                        self?.onState?("callKitStartFailed:\(error.localizedDescription)")
                    }
                }
            }
        }
    }

    func endUserCall() {
        callRequested = false
        guard let id = callUUID else { stopEngine(); return }
        controller.request(CXTransaction(action: CXEndCallAction(call: id))) { [weak self] error in
            if error != nil { self?.provider.reportCall(with: id, endedAt: Date(), reason: .remoteEnded) }
        }
    }

    func setMuted(_ muted: Bool) {
        queue.async { self.isMuted = muted }
        guard let id = callUUID else { return }
        controller.request(CXTransaction(action: CXSetMutedCallAction(call: id, muted: muted))) { _ in }
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        callActive = true
        provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
        action.fulfill()
        onState?("callKitConnecting")
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        // CallKit has activated the configured AVAudioSession. Start the I/O engine only here.
        startEngine()
        if let id = callUUID { provider.reportOutgoingCall(with: id, connectedAt: Date()) }
        onState?("callKitActive")
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        stopEngine()
        onState?("callKitAudioDeactivated")
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        let muted = action.isMuted
        queue.async { self.isMuted = muted }
        action.fulfill()
        onState?(muted ? "callKitMuted" : "callKitUnmuted")
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        stopEngine()
        callActive = false
        callRequested = false
        queue.async { self.isMuted = false }
        callUUID = nil
        action.fulfill()
        onState?("callKitEnded")
    }

    func providerDidReset(_ provider: CXProvider) {
        stopEngine()
        callActive = false
        callRequested = false
        queue.async { self.isMuted = false }
        callUUID = nil
        onState?("callKitReset")
    }

    private func startEngine() {
        guard callActive, !engine.isRunning else { return }
        let input = engine.inputNode
        do { try input.setVoiceProcessingEnabled(true) }
        catch { NSLog("SawU voice processing unavailable: %@", error.localizedDescription) }
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0 else {
            onState?("microphoneUnavailable")
            return
        }
        sampleRate = format.sampleRate
        if !tapInstalled {
            input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
                guard let self, let channel = buffer.floatChannelData?[0] else { return }
                let count = Int(buffer.frameLength)
                let data = Data(bytes: channel, count: count * MemoryLayout<Float>.size)
                self.queue.async {
                    if self.isMuted { return }
                    self.frameBuffer.append(data)
                    while self.frameBuffer.count >= self.targetFrameBytes {
                        let chunk = self.frameBuffer.prefix(self.targetFrameBytes)
                        let output = Data(chunk)
                        self.frameBuffer.removeFirst(self.targetFrameBytes)
                        self.onPCM?(output, self.sampleRate)
                    }
                }
            }
            tapInstalled = true
        }
        do {
            engine.prepare()
            try engine.start()
        } catch {
            onState?("audioEngineStartFailed:\(error.localizedDescription)")
        }
    }

    private func stopEngine() {
        if engine.isRunning { engine.stop() }
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        queue.async { self.frameBuffer.removeAll(keepingCapacity: false) }
    }

    @objc private func audioInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .began {
            stopEngine()
            onState?("audioInterrupted")
        } else if type == .ended {
            // CallKit owns reactivation. Wait for provider(_:didActivate:) before restarting I/O.
            onState?("audioInterruptionEnded")
        }
    }
}
