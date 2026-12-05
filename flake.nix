{
  inputs = {
    utils.url = "github:numtide/flake-utils";
  };
  outputs =
    {
      self,
      nixpkgs,
      utils,
    }:
    utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system};

        vscodeSrc = pkgs.buildNpmPackage {
          pname = "sugarcube2-lsp";
          version = "0.0.1";
          src = ./.;
          npmDepsHash = "sha256-cl+eS3JCiFuNdGkNiq0UcjQR51TwrCa8kIk3Ui6K18s=";
          npmBuildScript = "package:vsix";

          installPhase = ''
            runHook preInstall 

            mkdir -p $out
            cp ./vscode/*.vsix $out/

            runHook postInstall
          '';
        };

        vscodeExt = pkgs.vscode-utils.buildVscodeExtension {
          pname = "sugarcube2-lsp";
          vscodeExtName = "sugarcube2-lsp";
          version = "0.0.1";
          src = vscodeSrc;
          vscodeExtPublisher = "fallenstar";
          vscodeExtUniqueId = "fallenstar.sugarcube2-lsp";
        };
      in
      {
        devShell = pkgs.mkShell {
          buildInputs = with pkgs; [
            nodejs_24
            appimage-run
          ];
        };

        packages = rec {
          vscodeExtension = vscodeExt;
          default = vscodeExtension;
        };
      }
    );
}
