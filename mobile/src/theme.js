// QVAC Library 2.0 tokens for Jarvis, from the QVAC Blueprint UI kit (src/theme/tokens/figma.generated.ts,
// read 2026-11-25). Values are Figma's: never edit one by hand, re-copy them when the library changes.
// Names follow Figma: colors.Surface['primary-elevated'] is "Surface/primary-elevated".
// One import per weight: the package index would bundle all 18 Geist files (1.6 MB).
import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular'
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium'
import { Geist_600SemiBold } from '@expo-google-fonts/geist/600SemiBold'

export const fontFiles = { Geist_400Regular, Geist_500Medium, Geist_600SemiBold }

// Mapped colours, one set per mode.
export const colorModes = {
  dark: {
    Text: { heading: '#ffffff', 'body-primary': '#ffffff', 'body-secondary': '#7c7d7e', action: '#16e3c1', 'on-action': '#0f1010', highlighted: '#16e3c1', disabled: '#515253', error: '#f05454', warning: '#fdca40', success: '#3cb371' },
    Surface: { page: '#161718', primary: '#252728', 'primary-elevated': '#1e1f20', 'primary-pressed': '#095b4d', secondary: '#095b4d', highlighted: '#16e3c1', action: '#ffffff', 'action-pressed': '#d3d4d4', knob: '#ffffff', disabled: '#1e1f20', error: '#602222', warning: '#65511a', success: '#18482d' },
    Border: { primary: '#252728', 'on-primary': '#1e1f20', 'action-subtle': '#1e1f20', 'action-strong': '#ffffff', disabled: '#515253', error: '#903232', warning: '#987926', success: '#246b44', focus: '#16e3c1' },
    Data: { red: '#f05454', orange: '#f78a2a', yellow: '#fdca40', green: '#3cb371', blue: '#3ba4e0', purple: '#a071e3' }
  },
  light: {
    Text: { heading: '#0f1010', 'body-primary': '#0f1010', 'body-secondary': '#515253', action: '#0d8874', 'on-action': '#ffffff', highlighted: '#0d8874', disabled: '#a8a9a9', error: '#c04343', warning: '#caa233', success: '#308f5a' },
    Surface: { page: '#e9e9e9', primary: '#d3d4d4', 'primary-elevated': '#dedfdf', 'primary-pressed': '#d3d4d4', secondary: '#12b69a', highlighted: '#0d8874', action: '#0f1010', 'action-pressed': '#0f1010', knob: '#ffffff', disabled: '#d3d4d4', error: '#fcdddd', warning: '#fff4d9', success: '#d8f0e3' },
    Border: { primary: '#d3d4d4', 'on-primary': '#bebebe', 'action-subtle': '#a8a9a9', 'action-strong': '#0f1010', disabled: '#252728', error: '#f9bbbb', warning: '#feeab3', success: '#b1e1c6', focus: '#0d8874' },
    Data: { red: '#f05454', orange: '#f78a2a', yellow: '#fdca40', green: '#3cb371', blue: '#3ba4e0', purple: '#a071e3' }
  }
}

// Brand scale/* (spacing and sizes), Border Radius/*, Border Width/*.
export const scale = { 0: 0, 25: 1, 50: 2, 100: 4, 150: 6, 200: 8, 300: 12, 400: 16, 500: 20, 600: 24, 700: 28, 800: 32, 900: 40, 1000: 48, 1100: 64, 1200: 72 }
export const radius = { none: 0, xsm: 4, sm: 6, md: 8, lg: 12, xl: 16, round: 72 }
export const border = { sm: 1, md: 2 }

// Text styles (Figma names). Android: no font padding, so spacing matches Figma.
const face = { Regular: 'Geist_400Regular', Medium: 'Geist_500Medium', SemiBold: 'Geist_600SemiBold' }
const style = (w, size, line) => ({ fontFamily: face[w], fontSize: size, lineHeight: line, includeFontPadding: false })
export const type = {
  H4: style('Medium', 28, 36),
  H5: style('Medium', 24, 28),
  H6: style('Medium', 20, 24),
  'L/Regular': style('Regular', 16, 20),
  'L/Medium': style('Medium', 16, 20),
  'M/Regular': style('Regular', 14, 20),
  'M/Medium': style('Medium', 14, 20),
  Button: style('Medium', 14, 20),
  Caption: style('Medium', 12, 16)
}

// Not a token yet in the library (Blueprint src/theme/overlay.ts): the backdrop behind sheets.
export const overlay = 'rgba(0, 0, 0, 0.6)'
