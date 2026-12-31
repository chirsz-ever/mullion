// Generated from glfw/include/GLFW/glfw3.h and glfw/src/wl_init.c (createKeyTables)

/** Keyboard keys (values match GLFW key tokens). */
export enum Key {
  Unknown = -1,
  Space = 32,
  Apostrophe = 39,
  Comma = 44,
  Minus = 45,
  Period = 46,
  Slash = 47,
  Digit0 = 48,
  Digit1 = 49,
  Digit2 = 50,
  Digit3 = 51,
  Digit4 = 52,
  Digit5 = 53,
  Digit6 = 54,
  Digit7 = 55,
  Digit8 = 56,
  Digit9 = 57,
  Semicolon = 59,
  Equal = 61,
  A = 65,
  B = 66,
  C = 67,
  D = 68,
  E = 69,
  F = 70,
  G = 71,
  H = 72,
  I = 73,
  J = 74,
  K = 75,
  L = 76,
  M = 77,
  N = 78,
  O = 79,
  P = 80,
  Q = 81,
  R = 82,
  S = 83,
  T = 84,
  U = 85,
  V = 86,
  W = 87,
  X = 88,
  Y = 89,
  Z = 90,
  LeftBracket = 91,
  Backslash = 92,
  RightBracket = 93,
  GraveAccent = 96,
  World1 = 161,
  World2 = 162,
  Escape = 256,
  Enter = 257,
  Tab = 258,
  Backspace = 259,
  Insert = 260,
  Delete = 261,
  Right = 262,
  Left = 263,
  Down = 264,
  Up = 265,
  PageUp = 266,
  PageDown = 267,
  Home = 268,
  End = 269,
  CapsLock = 280,
  ScrollLock = 281,
  NumLock = 282,
  PrintScreen = 283,
  Pause = 284,
  F1 = 290,
  F2 = 291,
  F3 = 292,
  F4 = 293,
  F5 = 294,
  F6 = 295,
  F7 = 296,
  F8 = 297,
  F9 = 298,
  F10 = 299,
  F11 = 300,
  F12 = 301,
  F13 = 302,
  F14 = 303,
  F15 = 304,
  F16 = 305,
  F17 = 306,
  F18 = 307,
  F19 = 308,
  F20 = 309,
  F21 = 310,
  F22 = 311,
  F23 = 312,
  F24 = 313,
  F25 = 314,
  Kp0 = 320,
  Kp1 = 321,
  Kp2 = 322,
  Kp3 = 323,
  Kp4 = 324,
  Kp5 = 325,
  Kp6 = 326,
  Kp7 = 327,
  Kp8 = 328,
  Kp9 = 329,
  KpDecimal = 330,
  KpDivide = 331,
  KpMultiply = 332,
  KpSubtract = 333,
  KpAdd = 334,
  KpEnter = 335,
  KpEqual = 336,
  LeftShift = 340,
  LeftControl = 341,
  LeftAlt = 342,
  LeftSuper = 343,
  RightShift = 344,
  RightControl = 345,
  RightAlt = 346,
  RightSuper = 347,
  Menu = 348,
}

/** Linux evdev scancode -> Key. Shared by Wayland and X11 (X keycode = evdev + 8). */
export const EVDEV_TO_KEY: Record<number, Key> = {
  41: Key.GraveAccent, // KEY_GRAVE
  2: Key.Digit1, // KEY_1
  3: Key.Digit2, // KEY_2
  4: Key.Digit3, // KEY_3
  5: Key.Digit4, // KEY_4
  6: Key.Digit5, // KEY_5
  7: Key.Digit6, // KEY_6
  8: Key.Digit7, // KEY_7
  9: Key.Digit8, // KEY_8
  10: Key.Digit9, // KEY_9
  11: Key.Digit0, // KEY_0
  57: Key.Space, // KEY_SPACE
  12: Key.Minus, // KEY_MINUS
  13: Key.Equal, // KEY_EQUAL
  16: Key.Q, // KEY_Q
  17: Key.W, // KEY_W
  18: Key.E, // KEY_E
  19: Key.R, // KEY_R
  20: Key.T, // KEY_T
  21: Key.Y, // KEY_Y
  22: Key.U, // KEY_U
  23: Key.I, // KEY_I
  24: Key.O, // KEY_O
  25: Key.P, // KEY_P
  26: Key.LeftBracket, // KEY_LEFTBRACE
  27: Key.RightBracket, // KEY_RIGHTBRACE
  30: Key.A, // KEY_A
  31: Key.S, // KEY_S
  32: Key.D, // KEY_D
  33: Key.F, // KEY_F
  34: Key.G, // KEY_G
  35: Key.H, // KEY_H
  36: Key.J, // KEY_J
  37: Key.K, // KEY_K
  38: Key.L, // KEY_L
  39: Key.Semicolon, // KEY_SEMICOLON
  40: Key.Apostrophe, // KEY_APOSTROPHE
  44: Key.Z, // KEY_Z
  45: Key.X, // KEY_X
  46: Key.C, // KEY_C
  47: Key.V, // KEY_V
  48: Key.B, // KEY_B
  49: Key.N, // KEY_N
  50: Key.M, // KEY_M
  51: Key.Comma, // KEY_COMMA
  52: Key.Period, // KEY_DOT
  53: Key.Slash, // KEY_SLASH
  43: Key.Backslash, // KEY_BACKSLASH
  1: Key.Escape, // KEY_ESC
  15: Key.Tab, // KEY_TAB
  42: Key.LeftShift, // KEY_LEFTSHIFT
  54: Key.RightShift, // KEY_RIGHTSHIFT
  29: Key.LeftControl, // KEY_LEFTCTRL
  97: Key.RightControl, // KEY_RIGHTCTRL
  56: Key.LeftAlt, // KEY_LEFTALT
  100: Key.RightAlt, // KEY_RIGHTALT
  125: Key.LeftSuper, // KEY_LEFTMETA
  126: Key.RightSuper, // KEY_RIGHTMETA
  127: Key.Menu, // KEY_COMPOSE
  69: Key.NumLock, // KEY_NUMLOCK
  58: Key.CapsLock, // KEY_CAPSLOCK
  210: Key.PrintScreen, // KEY_PRINT
  70: Key.ScrollLock, // KEY_SCROLLLOCK
  119: Key.Pause, // KEY_PAUSE
  111: Key.Delete, // KEY_DELETE
  14: Key.Backspace, // KEY_BACKSPACE
  28: Key.Enter, // KEY_ENTER
  102: Key.Home, // KEY_HOME
  107: Key.End, // KEY_END
  104: Key.PageUp, // KEY_PAGEUP
  109: Key.PageDown, // KEY_PAGEDOWN
  110: Key.Insert, // KEY_INSERT
  105: Key.Left, // KEY_LEFT
  106: Key.Right, // KEY_RIGHT
  108: Key.Down, // KEY_DOWN
  103: Key.Up, // KEY_UP
  59: Key.F1, // KEY_F1
  60: Key.F2, // KEY_F2
  61: Key.F3, // KEY_F3
  62: Key.F4, // KEY_F4
  63: Key.F5, // KEY_F5
  64: Key.F6, // KEY_F6
  65: Key.F7, // KEY_F7
  66: Key.F8, // KEY_F8
  67: Key.F9, // KEY_F9
  68: Key.F10, // KEY_F10
  87: Key.F11, // KEY_F11
  88: Key.F12, // KEY_F12
  183: Key.F13, // KEY_F13
  184: Key.F14, // KEY_F14
  185: Key.F15, // KEY_F15
  186: Key.F16, // KEY_F16
  187: Key.F17, // KEY_F17
  188: Key.F18, // KEY_F18
  189: Key.F19, // KEY_F19
  190: Key.F20, // KEY_F20
  191: Key.F21, // KEY_F21
  192: Key.F22, // KEY_F22
  193: Key.F23, // KEY_F23
  194: Key.F24, // KEY_F24
  98: Key.KpDivide, // KEY_KPSLASH
  55: Key.KpMultiply, // KEY_KPASTERISK
  74: Key.KpSubtract, // KEY_KPMINUS
  78: Key.KpAdd, // KEY_KPPLUS
  82: Key.Kp0, // KEY_KP0
  79: Key.Kp1, // KEY_KP1
  80: Key.Kp2, // KEY_KP2
  81: Key.Kp3, // KEY_KP3
  75: Key.Kp4, // KEY_KP4
  76: Key.Kp5, // KEY_KP5
  77: Key.Kp6, // KEY_KP6
  71: Key.Kp7, // KEY_KP7
  72: Key.Kp8, // KEY_KP8
  73: Key.Kp9, // KEY_KP9
  83: Key.KpDecimal, // KEY_KPDOT
  117: Key.KpEqual, // KEY_KPEQUAL
  96: Key.KpEnter, // KEY_KPENTER
  86: Key.World2, // KEY_102ND
};
