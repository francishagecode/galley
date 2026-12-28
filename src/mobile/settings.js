// What the phone starts with where that differs from the desktop (see
// DEFAULT_SETTINGS in preferences.js), and the settings only it has.
export const PHONE_SETTINGS = {
  fontFamily: "sans-serif",
  fontSize: 17,
  lineNumbers: false,
  // The desktop's ways that aren't for a small screen or its keyboard.
  folding: false,
  scrollPastEnd: false,
  colorSwatches: false,
  hangingIndent: false,
  hoverInfo: false,
  parameterHints: false,
  continueLists: false, // see smartLists
  pasteFormatted: false,
  sectionInTitle: false,
  statusLine: false,
  fileTabs: false,
  showTextFiles: false, // the files panel has them all
  autocorrect: true, // the keyboard's suggestions and corrections
  dailyGoal: 300, // words; 0 for none
  haptics: true,
  liveMath: true, // a strip with the equation being written
  smartLists: true, // Enter makes the next item
  readingFits: false, // read with the text laid out for the screen, not as it's printed
  readingSize: 18, // px, then
  followSystem: true, // the light theme below when the phone is in light mode
  lightTheme: "paper",
};
