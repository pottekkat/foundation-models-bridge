cask "foundation-models-bridge" do
  version "0.1.0"
  sha256 "13843e5c837d9fb407692d744989d9a614e84b897f2ddd2bf953e13d11ebd986"

  url "https://github.com/pottekkat/foundation-models-bridge/releases/download/v#{version}/FoundationModelsBridge.zip"
  name "Foundation Models Bridge"
  desc "Lets Chromium extensions use Apple's on-device language model"
  homepage "https://github.com/pottekkat/foundation-models-bridge"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on arch: :arm64
  depends_on macos: :tahoe

  app "Foundation Models Bridge.app"

  # The app isn't notarized, so clear the quarantine flag to let it open
  # without a Gatekeeper warning.
  postflight_steps do
    run "/usr/bin/xattr",
        args:         ["-dr", "com.apple.quarantine", "{{appdir}}/Foundation Models Bridge.app"],
        must_succeed: false
  end

  zap trash: [
    "~/Library/Application Support/*/*/NativeMessagingHosts/io.github.pottekkat.foundation_models_bridge.json",
    "~/Library/Application Support/*/NativeMessagingHosts/io.github.pottekkat.foundation_models_bridge.json",
    "~/Library/Application Support/io.github.pottekkat.FoundationModelsBridge",
  ]

  caveats <<~EOS
    Open Foundation Models Bridge once so it can register with your browsers.
  EOS
end
