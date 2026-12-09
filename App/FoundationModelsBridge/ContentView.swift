import Approvals
import FoundationModels
import SwiftUI

struct ContentView: View {
    @Environment(Bridge.self) private var bridge

    var body: some View {
        @Bindable var bridge = bridge
        Form {
            if let failure = bridge.failure {
                Section {
                    Text(failure.localizedDescription).foregroundStyle(.red)
                }
            }
            Section("Apple Intelligence") {
                LabeledContent("Model", value: bridge.model.description)
            }
            Section {
                if bridge.approvals.isEmpty {
                    Text("Extensions ask for access from their own pages.")
                        .foregroundStyle(.secondary)
                }
                ForEach(bridge.approvals) { approval in
                    LabeledContent {
                        Button("Remove") { bridge.remove(approval) }
                    } label: {
                        Text(approval.name.isEmpty ? "Unnamed extension" : approval.name)
                        Text(approval.id).monospaced()
                    }
                }
            } header: {
                Text("Extensions")
            }
            Section("Browsers") {
                if bridge.registrations.isEmpty, bridge.failure == nil {
                    Text("No supported browser is installed.")
                        .foregroundStyle(.secondary)
                }
                ForEach(bridge.registrations, id: \.browser) { registration in
                    LabeledContent(registration.browser.name) {
                        if let error = registration.error {
                            Text(error.localizedDescription).foregroundStyle(.red)
                        } else {
                            Image(systemName: "checkmark").foregroundStyle(.green)
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 480)
        .fixedSize(horizontal: false, vertical: true)
        .sheet(item: $bridge.request) { request in
            ApprovalView(request: request)
        }
        .alert(
            "Something went wrong",
            isPresented: Binding {
                bridge.error != nil
            } set: {
                if !$0 { bridge.error = nil }
            },
            presenting: bridge.error
        ) { _ in
        } message: { error in
            Text(error.localizedDescription)
        }
    }
}

private struct ApprovalView: View {
    @Environment(Bridge.self) private var bridge
    @Environment(\.dismiss) private var dismiss
    let request: Bridge.Request

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Allow “\(request.name.isEmpty ? "Unnamed extension" : request.name)” to use Apple Foundation Models?")
                .font(.headline)
            Text(
                "The extension’s ID is \(Text(request.id).monospaced()). Check that it matches the extension in your browser’s extensions page, since anyone can choose the name."
            )
            .foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button("Don’t Allow", role: .cancel) { dismiss() }
                Button("Allow") {
                    bridge.approve(request)
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding()
        .frame(width: 400)
    }
}

extension SystemLanguageModel.Availability {
    var description: String {
        switch self {
        case .available: "Ready"
        case .unavailable(.deviceNotEligible): "This Mac doesn’t support Apple Intelligence"
        case .unavailable(.appleIntelligenceNotEnabled): "Turn on Apple Intelligence in System Settings"
        case .unavailable(.modelNotReady): "Downloading"
        case .unavailable: "Unavailable"
        }
    }
}
