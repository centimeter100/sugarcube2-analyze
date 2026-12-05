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
        version = "0.0.1";
        pname = "sugarcube2-lsp";

        vscodeSrc = pkgs.buildNpmPackage {
          inherit version;
          name = "sugarcube2-lsp-${version}.vsix";
          src = ./.;
          npmDepsHash = "sha256-UfXL9rMDlbGqU0lm3GI8tFKVmJhSXEFoWviflR8sr8E=";
          npmBuildScript = "build:vscode";
          nativeBuildInputs = [ pkgs.vsce ];

          installPhase = ''
            runHook preInstall 

            cd ./vscode/
            vsce package --no-dependencies --out "$out"

            runHook postInstall
          '';
        };

        vscodeExt = pkgs.vscode-utils.buildVscodeExtension {
          inherit pname version;
          vscodeExtName = pname;
          src = vscodeSrc;
          vscodeExtPublisher = "fallenstar";
          vscodeExtUniqueId = "fallenstar.${pname}";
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
