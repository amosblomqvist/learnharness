// Apple's on-device speech recognition (SpeechAnalyzer + SpeechTranscriber,
// macOS 26+) for LearnHarness dictation. The server (apple.ts) runs one of
// these per call, so a crash or hang fails that call and nothing else.
//
// Commands, one JSON object per output line:
//   status [locale]      → {"available","locale","locales":[{id,label,installed}]}
//                          `locale` is the requested one resolved to a supported
//                          locale, else the Mac's own, else English; null if none.
//   install <locale>     → {"progress":0…1} lines, then {"done":true}
//   transcribe <locale>  ← stdin: mono 16 kHz signed 16-bit little-endian PCM
//                        → {"text":"…"}
// Any failure prints {"error":"…"} and exits 1.
//
// Approach adapted from Talkify (github.com/tornikegomareli/Talkify, MIT).

import AVFoundation
import Foundation
import Speech

private let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
/// Labels are English like the rest of the app.
private let display = Locale(identifier: "en_US")

private func emit(_ object: [String: Any]) {
	let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
	FileHandle.standardOutput.write(data)
	FileHandle.standardOutput.write(Data([0x0A]))
}

private struct Failure: Error, CustomStringConvertible {
	let description: String
	init(_ description: String) { self.description = description }
}

private func label(for locale: Locale) -> String {
	display.localizedString(forIdentifier: locale.identifier) ?? locale.identifier
}

private func resolve(_ identifier: String?) async -> Locale? {
	if let identifier, !identifier.isEmpty,
	   let picked = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) {
		return picked
	}
	if let mac = await SpeechTranscriber.supportedLocale(equivalentTo: .current) { return mac }
	return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en_US"))
}

/// Exact match only: install and transcribe take the id status reported.
private func supported(_ identifier: String) async throws -> Locale {
	guard SpeechTranscriber.isAvailable else { throw Failure("Apple speech recognition is unavailable on this Mac") }
	let wanted = Locale(identifier: identifier)
	guard let locale = await SpeechTranscriber.supportedLocales.first(where: { $0.identifier == wanted.identifier }) else {
		throw Failure("Apple speech recognition does not support \(identifier)")
	}
	return locale
}

private func transcriber(for locale: Locale) -> SpeechTranscriber {
	// Final results only: the text is inserted once, after Stop.
	SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
}

private func status(_ requested: String?) async {
	guard SpeechTranscriber.isAvailable else {
		emit(["available": false, "locale": NSNull(), "locales": []])
		return
	}
	let installed = Set(await SpeechTranscriber.installedLocales.map(\.identifier))
	let locales = await SpeechTranscriber.supportedLocales
		.map { ["id": $0.identifier, "label": label(for: $0), "installed": installed.contains($0.identifier)] as [String: Any] }
		.sorted { ($0["label"] as! String).localizedStandardCompare($1["label"] as! String) == .orderedAscending }
	let locale = await resolve(requested)
	emit(["available": true, "locale": locale.map { $0.identifier as Any } ?? NSNull(), "locales": locales])
}

private func install(_ identifier: String) async throws {
	let locale = try await supported(identifier)
	let module = transcriber(for: locale)
	guard let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) else {
		emit(["done": true])
		return
	}
	emit(["progress": 0])
	let progress = request.progress
	let reporter = Task {
		while !Task.isCancelled {
			try? await Task.sleep(for: .milliseconds(250))
			if Task.isCancelled { return }
			emit(["progress": progress.fractionCompleted])
		}
	}
	defer { reporter.cancel() }
	try await request.downloadAndInstall()
	emit(["done": true])
}

private func transcribe(_ identifier: String) async throws {
	let locale = try await supported(identifier)
	let module = transcriber(for: locale)
	if try await AssetInventory.assetInstallationRequest(supporting: [module]) != nil {
		throw Failure("The \(label(for: locale)) speech model is not installed")
	}
	let pcm = FileHandle.standardInput.readDataToEndOfFile()
	let frames = AVAudioFrameCount(pcm.count / 2)
	guard frames > 0 else {
		emit(["text": ""])
		return
	}
	guard let source = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: frames) else { throw Failure("Could not read the audio") }
	source.frameLength = frames
	pcm.withUnsafeBytes { raw in
		source.int16ChannelData![0].update(from: raw.bindMemory(to: Int16.self).baseAddress!, count: Int(frames))
	}

	guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
		throw Failure("Apple speech recognition offered no audio format")
	}
	let buffer = try convert(source, to: format)
	let analyzer = SpeechAnalyzer(modules: [module])
	async let text: String = {
		var out = ""
		for try await result in module.results { out += String(result.text.characters) }
		return out
	}()
	let (input, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
	feed.yield(AnalyzerInput(buffer: buffer))
	feed.finish()
	try await analyzer.start(inputSequence: input)
	try await analyzer.finalizeAndFinishThroughEndOfInput()
	emit(["text": try await text.trimmingCharacters(in: .whitespacesAndNewlines)])
}

private func convert(_ source: AVAudioPCMBuffer, to format: AVAudioFormat) throws -> AVAudioPCMBuffer {
	if source.format == format { return source }
	guard let converter = AVAudioConverter(from: source.format, to: format) else { throw Failure("Could not convert the audio") }
	let ratio = format.sampleRate / source.format.sampleRate
	let capacity = AVAudioFrameCount((Double(source.frameLength) * ratio).rounded(.up)) + 1024
	guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { throw Failure("Could not convert the audio") }
	var given = false
	var failure: NSError?
	let state = converter.convert(to: out, error: &failure) { _, inputStatus in
		if given {
			inputStatus.pointee = .endOfStream
			return nil
		}
		given = true
		inputStatus.pointee = .haveData
		return source
	}
	if state == .error { throw Failure(failure?.localizedDescription ?? "Could not convert the audio") }
	return out
}

@main
struct AppleSpeech {
	static func main() async {
		let args = Array(CommandLine.arguments.dropFirst())
		do {
			switch (args.first, args.count) {
			case ("status", 1): await status(nil)
			case ("status", 2): await status(args[1])
			case ("install", 2): try await install(args[1])
			case ("transcribe", 2): try await transcribe(args[1])
			default: throw Failure("usage: apple-speech status [locale] | install <locale> | transcribe <locale>")
			}
		} catch {
			emit(["error": "\(error)"])
			exit(1)
		}
	}
}
