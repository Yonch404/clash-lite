module.exports = async function afterPack(context) {
  // Existing portable installs include 7za 21.07, which cannot decode the ARM64 filter.
  if (
    context.electronPlatformName === 'win32' &&
    context.arch === require('electron-builder').Arch.arm64
  ) {
    process.env.ELECTRON_BUILDER_7Z_FILTER = 'OFF'
  }
  if (context.electronPlatformName !== 'linux') return

  // electron-builder installs deb/rpm payloads into /opt/${sanitizedProductName}.
  // Keep the display name as "Clash Lite", but use a shell-friendly Linux directory.
  context.packager.appInfo.sanitizedProductName = 'clash-lite'
}
