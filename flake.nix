{
  description = "Live latency test source: FFmpeg test pattern with a UTC clock and a QR timestamp";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs = { self, nixpkgs }:
    let
      # Intel macOS isn't listed: nixpkgs 26.11 dropped x86_64-darwin.
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.ffmpeg-full # libx264, libqrencode, libquirc, freetype, fontconfig, TLS for rtmps
            pkgs.nodejs_22 # ships npm
            pkgs.bashInteractive # bash 5 for $EPOCHREALTIME (macOS ships bash 3.2)
            pkgs.awscli2 # AWS CLI v2: cdk deploy credentials, infra/scripts/ivs-env.sh and ivs-health.sh
            pkgs.jq # reading EventBridge events from CloudWatch Logs by hand (format-ceiling spike 1.3)
          ];
          # drawtext uses font=DejaVu Sans Mono; pin it so the clock renders the same everywhere.
          FONTCONFIG_FILE = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
          # Playwright for harness/: npm's playwright package must be the same version as these browsers
          # (harness/package.json pins it; the harness checks PLAYWRIGHT_NIX_VERSION). Chromium only: no
          # Firefox, WebKit or headless shell.
          PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers-chromium}";
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true"; # NixOS has none of the distro packages it checks for
          PLAYWRIGHT_NIX_VERSION = pkgs.playwright-driver.version;
        };
      });
    };
}
