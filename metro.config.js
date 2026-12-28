const {
  getSentryExpoConfig
} = require("@sentry/react-native/metro");

const config = getSentryExpoConfig(__dirname, {
  // The app only uses Sentry's native (mobile) session replay and the React
  // Native feedback form. Left in, the browser SDK's web replay and web
  // feedback widget ship in every iOS and Android bundle without ever running.
  includeWebReplay: false,
  includeWebFeedback: false,
});

// react-native-qrcode-svg imports `react-native-svg/css` for one optional
// feature (`logoSVG` given a bundled asset), and that sub-package drags a full
// CSS parser, its MDN property tables and a selector engine into the bundle:
// about half a megabyte of minified JS for a prop this app never passes.
// Resolve that one import to an empty module. If a ticket QR ever needs an
// SVG logo from an asset, remove this.
const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    moduleName === 'react-native-svg/css' &&
    /[\\/]react-native-qrcode-svg[\\/]/.test(context.originModulePath ?? '')
  ) {
    return { type: 'empty' };
  }
  return upstreamResolveRequest
    ? upstreamResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

// Reduce file watching to fix EMFILE error
config.watchFolders = [];

module.exports = config;
