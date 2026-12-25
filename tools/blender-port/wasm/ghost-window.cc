/* GHOST for the browser: GHOST's headless system and window (Blender's own system without windows) with the browser's
 * clipboard, and the browser's keys as GHOST's keys, as each GHOST system converts its own (here from a DOM
 * KeyboardEvent's `code`, the physical key, and its `key` for letters, as X11 and Wayland take a letter from the
 * keyboard layout). */
#include "intern/GHOST_Buttons.cc"
#include "intern/GHOST_ContextNone.cc"
#include "intern/GHOST_EventManager.cc"
#include "intern/GHOST_ModifierKeys.cc"
#include "intern/GHOST_Rect.cc"
#include "intern/GHOST_System.cc"
#include "intern/GHOST_TimerManager.cc"
#include "intern/GHOST_Window.cc"
#include "intern/GHOST_WindowManager.cc"
#include "intern/GHOST_WindowNULL.hh"
#include "intern/GHOST_SystemHeadless.hh"

#include <cstdlib>
#include <cstring>
#include <string_view>

#define IMPORT(name) extern "C" __attribute__((import_module("env"), import_name(#name)))

/* The clipboard as the page last knew it (windowmanager/wm-clipboard.js), since the browser reads it only
 * asynchronously: its text (UTF-8), and its image (RGBA, from the top row) with its size, 0 without one. */
IMPORT(clipboard_text_length) int clipboard_text_length();
IMPORT(clipboard_text_read) void clipboard_text_read(char *buf);
IMPORT(clipboard_text_write) void clipboard_text_write(const char *buf, int len);
IMPORT(clipboard_image_width) int clipboard_image_width();
IMPORT(clipboard_image_height) int clipboard_image_height();
IMPORT(clipboard_image_read) void clipboard_image_read(uint *rgba);
IMPORT(clipboard_image_write) void clipboard_image_write(const uint *rgba, int width, int height);

/* Images are upside down between Blender (from the bottom row) and the browser, as GHOST's other systems flip them. */
static void rows_flip(uint *to, const uint *from, int width, int height)
{
  for (int y = 0; y < height; y++) {
    memcpy(to + size_t(y) * width, from + size_t(height - 1 - y) * width, size_t(width) * sizeof(uint));
  }
}

class BrowserSystem : public GHOST_SystemHeadless {
 public:
  GHOST_TCapabilityFlag getCapabilities() const override { return GHOST_kCapabilityClipboardImage; }
  char *getClipboard(bool /*selection*/) const override
  {
    const int length = clipboard_text_length();
    char *text = static_cast<char *>(malloc(size_t(length) + 1));
    clipboard_text_read(text);
    text[length] = '\0';
    return text;
  }
  void putClipboard(const char *buffer, bool /*selection*/) const override { clipboard_text_write(buffer, int(strlen(buffer))); }
  GHOST_TSuccess hasClipboardImage() const override { return clipboard_image_width() ? GHOST_kSuccess : GHOST_kFailure; }
  uint *getClipboardImage(int *r_width, int *r_height) const override
  {
    *r_width = clipboard_image_width();
    *r_height = clipboard_image_height();
    if (!*r_width) {
      return nullptr;
    }
    const size_t size = size_t(*r_width) * size_t(*r_height);
    std::vector<uint> rows(size);
    clipboard_image_read(rows.data());
    uint *rgba = static_cast<uint *>(malloc(size * sizeof(uint)));
    rows_flip(rgba, rows.data(), *r_width, *r_height);
    return rgba;
  }
  GHOST_TSuccess putClipboardImage(uint *rgba, int width, int height) const override
  {
    std::vector<uint> rows(size_t(width) * size_t(height));
    rows_flip(rows.data(), rgba, width, height);
    clipboard_image_write(rows.data(), width, height);
    return GHOST_kSuccess;
  }
};

/* GHOST_ISystem::createSystemBackground, which wm_ghost_init_background calls, makes the browser's system. */
#define GHOST_SystemHeadless BrowserSystem
#include "intern/GHOST_ISystem.cc"
#undef GHOST_SystemHeadless

GHOST_IWindow *ghost_window_new(uint32_t width, uint32_t height)
{
  return GHOST_ISystem::getSystem()->createWindow("Blender", 0, 0, width, height, GHOST_kWindowStateNormal, {});
}

struct BrowserKey {
  const char *code;
  GHOST_TKey key;
};
static const BrowserKey browser_keys[] = {
    {"Backspace", GHOST_kKeyBackSpace},  {"Tab", GHOST_kKeyTab},
    {"Enter", GHOST_kKeyEnter},          {"Escape", GHOST_kKeyEsc},
    {"Space", GHOST_kKeySpace},          {"Quote", GHOST_kKeyQuote},
    {"Comma", GHOST_kKeyComma},          {"Minus", GHOST_kKeyMinus},
    {"Period", GHOST_kKeyPeriod},        {"Slash", GHOST_kKeySlash},
    {"Semicolon", GHOST_kKeySemicolon},  {"Equal", GHOST_kKeyEqual},
    {"BracketLeft", GHOST_kKeyLeftBracket}, {"BracketRight", GHOST_kKeyRightBracket},
    {"Backslash", GHOST_kKeyBackslash},  {"Backquote", GHOST_kKeyAccentGrave},
    {"ShiftLeft", GHOST_kKeyLeftShift},  {"ShiftRight", GHOST_kKeyRightShift},
    {"ControlLeft", GHOST_kKeyLeftControl}, {"ControlRight", GHOST_kKeyRightControl},
    {"AltLeft", GHOST_kKeyLeftAlt},      {"AltRight", GHOST_kKeyRightAlt},
    {"MetaLeft", GHOST_kKeyLeftOS},      {"MetaRight", GHOST_kKeyRightOS},
    {"IntlBackslash", GHOST_kKeyGrLess}, {"ContextMenu", GHOST_kKeyApp},
    {"CapsLock", GHOST_kKeyCapsLock},    {"NumLock", GHOST_kKeyNumLock},
    {"ScrollLock", GHOST_kKeyScrollLock}, {"ArrowLeft", GHOST_kKeyLeftArrow},
    {"ArrowRight", GHOST_kKeyRightArrow}, {"ArrowUp", GHOST_kKeyUpArrow},
    {"ArrowDown", GHOST_kKeyDownArrow},  {"PrintScreen", GHOST_kKeyPrintScreen},
    {"Pause", GHOST_kKeyPause},          {"Insert", GHOST_kKeyInsert},
    {"Delete", GHOST_kKeyDelete},        {"Home", GHOST_kKeyHome},
    {"End", GHOST_kKeyEnd},              {"PageUp", GHOST_kKeyUpPage},
    {"PageDown", GHOST_kKeyDownPage},    {"NumpadDecimal", GHOST_kKeyNumpadPeriod},
    {"NumpadEnter", GHOST_kKeyNumpadEnter}, {"NumpadAdd", GHOST_kKeyNumpadPlus},
    {"NumpadSubtract", GHOST_kKeyNumpadMinus}, {"NumpadMultiply", GHOST_kKeyNumpadAsterisk},
    {"NumpadDivide", GHOST_kKeyNumpadSlash},
};

/* The GHOST key of a DOM key: a letter by the layout's letter, digits, numpad digits and function keys by their
 * number, the rest from the table. */
GHOST_TKey ghost_key_from_browser(const char *code, const char *key)
{
  const std::string_view c = code;
  if (key && strlen(key) == 1 && ((key[0] >= 'a' && key[0] <= 'z') || (key[0] >= 'A' && key[0] <= 'Z'))) {
    return GHOST_TKey(GHOST_kKeyA + ((key[0] | 0x20) - 'a'));
  }
  if (c.size() == 4 && c.substr(0, 3) == "Key") {
    return GHOST_TKey(GHOST_kKeyA + (c[3] - 'A'));
  }
  if (c.size() == 6 && c.substr(0, 5) == "Digit") {
    return GHOST_TKey(GHOST_kKey0 + (c[5] - '0'));
  }
  if (c.size() == 7 && c.substr(0, 6) == "Numpad" && c[6] >= '0' && c[6] <= '9') {
    return GHOST_TKey(GHOST_kKeyNumpad0 + (c[6] - '0'));
  }
  if (c.size() >= 2 && c[0] == 'F' && c.size() <= 3 && c[1] >= '1' && c[1] <= '9') {
    const int number = std::stoi(std::string(c.substr(1)));
    if (number >= 1 && number <= 24) {
      return GHOST_TKey(GHOST_kKeyF1 + number - 1);
    }
  }
  for (const BrowserKey &entry : browser_keys) {
    if (c == entry.code) {
      return entry.key;
    }
  }
  return GHOST_kKeyUnknown;
}
