import Approvals
import Foundation
import FoundationModelsBridge

/// The native messaging host Chrome starts for each connection. It serves one approved extension and exits when
/// the user removes or renews its approval.
@main
enum Host {
    static func main() async {
        // Chrome passes the caller's origin, chrome-extension://<id>/, as the first argument.
        guard let origin = CommandLine.arguments.dropFirst().first else {
            fail("Start this host from a browser extension with connectNative.")
        }
        guard await Approvals.watch(origin, onChange: { exit(EXIT_SUCCESS) }) else {
            fail("\(origin) isn't approved in Foundation Models Bridge.")
        }

        let engine = Engine()
        Task.detached {
            do {
                for try await message in NativeMessaging.messages(from: .standardInput) {
                    await engine.receive(message)
                }
            } catch {
                fail("Couldn't read a message: \(error)")
            }
            await engine.close()
        }

        // Writes block while the browser is busy, so they run on a queue of their own.
        let encoder = JSONEncoder()
        let stdout = DispatchQueue(label: "stdout")
        for await event in engine.events {
            let result = await withCheckedContinuation { continuation in
                stdout.async {
                    continuation.resume(
                        returning: Result { try NativeMessaging.write(encoder.encode(event), to: .standardOutput) }
                    )
                }
            }
            if case .failure(let error) = result {
                fail("Couldn't send a reply: \(error)")
            }
        }
        exit(EXIT_SUCCESS)
    }

    private static func fail(_ message: String) -> Never {
        FileHandle.standardError.write(Data("\(message)\n".utf8))
        exit(EXIT_FAILURE)
    }
}
