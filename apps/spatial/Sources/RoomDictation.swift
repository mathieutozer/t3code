#if os(visionOS)
  import AVFoundation
  import Foundation
  import Observation
  import Speech

  @Observable
  @MainActor
  final class RoomDictation {
    enum State: Equatable {
      case idle
      case preparing
      case listening
      case finishing
    }

    private(set) var state: State = .idle
    private(set) var statusMessage = "Face the avatar to talk"
    var errorMessage: String?

    private var generation = 0
    private var setupTask: Task<Void, Never>?
    private var resultTask: Task<Void, Never>?
    private var finishingTask: Task<Void, Never>?
    private var captureSession: SpeechCaptureSession?
    private var analyzer: SpeechAnalyzer?
    private var inputs: AsyncThrowingStream<AnalyzerInput, any Error>.Continuation?
    private var transcript = AttributedString()
    private var onDraft: (@MainActor (String) -> Void)?

    private static var microphoneDeniedMessage: String {
      "Microphone access is off. Allow it in Settings ▸ Privacy & Security ▸ Microphone."
    }

    func start(onDraft: @escaping @MainActor (String) -> Void) {
      guard state == .idle else { return }
      generation += 1
      let gen = generation
      transcript = ""
      self.errorMessage = nil
      self.onDraft = onDraft
      self.state = .preparing
      self.statusMessage = "Preparing microphone…"

      setupTask = Task { [weak self] in
        await self?.startSession(generation: gen)
      }
    }

    private func startSession(generation: Int) async {
      do {
        let allowed = await AVAudioApplication.requestRecordPermission()
        guard allowed else {
          throw NSError(
            domain: "RoomDictation", code: 1,
            userInfo: [
              NSLocalizedDescriptionKey: Self.microphoneDeniedMessage
            ])
        }
        try Task.checkCancellation()

        var locale = await DictationTranscriber.supportedLocale(equivalentTo: .current)
        if locale == nil {
          locale = await DictationTranscriber.supportedLocale(
            equivalentTo: Locale(identifier: "en_US"))
        }
        guard let locale else {
          throw NSError(
            domain: "RoomDictation", code: 2,
            userInfo: [
              NSLocalizedDescriptionKey:
                "Dictation in your language isn't supported on this device."
            ])
        }
        try Task.checkCancellation()

        let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]
        ) {
          self.statusMessage = "Downloading speech model…"
          try await request.downloadAndInstall()
        }
        try Task.checkCancellation()

        let (stream, continuation) = AsyncThrowingStream<AnalyzerInput, any Error>.makeStream()
        guard
          let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
        else {
          throw NSError(
            domain: "RoomDictation", code: 3,
            userInfo: [
              NSLocalizedDescriptionKey: "Dictation couldn’t find a supported audio format."
            ])
        }
        try Task.checkCancellation()
        let capture = SpeechCaptureSession(format: format, output: continuation)

        let analyzer = SpeechAnalyzer(modules: [transcriber])
        self.captureSession = capture
        self.analyzer = analyzer
        self.inputs = continuation

        resultTask = Task { [weak self] in
          do {
            for try await result in transcriber.results {
              guard let self, self.generation == generation, !Task.isCancelled else { return }
              self.updateTranscript(with: result)
            }
          } catch {
            self?.fail(error, generation: generation)
          }
        }

        try await analyzer.start(inputSequence: stream)
        try Task.checkCancellation()
        try capture.startRunning()
        try Task.checkCancellation()
        guard self.generation == generation else { return }

        self.state = .listening
        self.statusMessage = "Listening… Look away to send"
        self.setupTask = nil

      } catch {
        fail(error, generation: generation)
      }
    }

    func stop() async {
      if let finishingTask {
        await finishingTask.value
        return
      }
      guard state == .listening else {
        if state == .preparing { cancel() }
        return
      }
      state = .finishing
      statusMessage = "Finishing dictation…"
      let gen = generation
      let capture = captureSession
      let analyzer = analyzer
      let inputs = inputs
      let results = resultTask

      let task = Task { [weak self] in
        await capture?.stopRunning()
        inputs?.finish()
        do {
          try await analyzer?.finalizeAndFinishThroughEndOfInput()
          await results?.value
          guard let self, self.generation == gen else { return }
          self.clearSession()
        } catch {
          self?.fail(error, generation: gen)
        }
      }
      finishingTask = task
      await task.value
    }

    func cancel() {
      generation += 1
      setupTask?.cancel()
      resultTask?.cancel()
      finishingTask?.cancel()
      inputs?.finish()
      let capture = captureSession
      let analyzer = analyzer
      // Release the shared audio route before a subsequent turn can start using it.
      capture?.stopInput()
      clearSession()
      Task {
        await capture?.stopRunning()
        await analyzer?.cancelAndFinishNow()
      }
    }

    private func clearSession() {
      setupTask = nil
      resultTask = nil
      finishingTask = nil
      inputs = nil
      captureSession = nil
      analyzer = nil
      onDraft = nil
      state = .idle
      statusMessage = "Face the avatar to talk"
    }

    private func fail(_ error: any Error, generation: Int) {
      guard self.generation == generation else { return }
      cancel()
      errorMessage = error.localizedDescription
    }

    private func updateTranscript(with result: DictationTranscriber.Result) {
      var text = result.text
      text.audioTimeRange = result.range
      if let range = transcript.rangeOfAudioTimeRangeAttributes(intersecting: result.range) {
        transcript.replaceSubrange(range, with: text)
      } else {
        transcript.append(text)
      }
      let heard = String(transcript.characters)
      guard !heard.isEmpty else { return }
      onDraft?(heard)
    }
  }

  /// Captures the headset's routed microphone even when AVFoundation enumerates no capture devices.
  @MainActor
  private final class SpeechCaptureSession {
    private let engine = AVAudioEngine()
    private let format: AVAudioFormat
    private let output: AsyncThrowingStream<AnalyzerInput, any Error>.Continuation
    private let samples = AsyncStream<AVReadOnlyAudioPCMBuffer>.makeStream()
    private var conversion: Task<Void, Never>?
    private var audioActive = false
    private var tapped = false

    init(format: AVAudioFormat, output: AsyncThrowingStream<AnalyzerInput, any Error>.Continuation)
    {
      self.format = format
      self.output = output
    }

    func startRunning() throws {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothHFP])
      try session.setActive(true)
      audioActive = true
      let input = engine.inputNode
      let hardware = input.inputFormat(forBus: 0)
      guard hardware.sampleRate > 0, hardware.channelCount > 0 else {
        throw NSError(
          domain: "RoomDictation", code: 3,
          userInfo: [
            NSLocalizedDescriptionKey:
              "Vision Pro couldn’t open its microphone. Check microphone access in Settings, then try again."
          ])
      }

      let (stream, feed) = samples
      try input.installAudioTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
        feed.yield(buffer)
      }
      tapped = true
      engine.prepare()
      try engine.start()
      conversion = Task.detached(priority: .userInitiated) { [format, output] in
        let converter = AnalyzerInputConverter(analyzerFormat: format)
        do {
          for await buffer in stream {
            for input in try converter.convert(AVAudioPCMBuffer(copying: buffer), at: nil) {
              output.yield(input)
            }
          }
          for input in try converter.flush() { output.yield(input) }
          output.finish()
        } catch {
          output.finish(throwing: error)
        }
      }
    }

    func stopInput() {
      if engine.isRunning { engine.stop() }
      if tapped {
        engine.inputNode.removeTap(onBus: 0)
        tapped = false
      }
      samples.continuation.finish()
      if audioActive {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        audioActive = false
      }
    }

    func stopRunning() async {
      stopInput()
      await conversion?.value
    }
  }
#endif
