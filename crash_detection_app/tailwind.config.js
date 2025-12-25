/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./App.{js,jsx,ts,tsx}",
    "./app/**/*.{js,jsx,ts,tsx}",
    "./components/**/*.{js,jsx,ts,tsx}",
    "./providers/**/*.{js,jsx,ts,tsx}",
  ],
  // Required for NativeWind
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        // App background
        background: {
          DEFAULT: "#020617", // almost black (like slate-950)
          soft: "#020617",
        },

        // Primary blue accent
        primary: {
          50:  "#eff6ff",
          100: "#dbeafe",
          200: "#bfdbfe",
          300: "#93c5fd",
          400: "#60a5fa",
          500: "#3b82f6",
          600: "#2563eb", // main accent
          700: "#1d4ed8",
          800: "#1e40af",
          900: "#1e3a8a",
        },

        // Light/text-style palette from your earlier example
        light: {
          100: "#D6C6FF",
          200: "#A8B5DB",
          300: "#9CA4AB",
        },

        // Dark surfaces / cards
        dark: {
          100: "#1f2937", // gray-800-ish
          200: "#020617", // near-black
        },

        // Secondary accent for highlights if needed
        accent: "#AB8BFF",
        darkaccent: "#7A5FFF",
      },
      fontFamily: {
        sans: [
          "System",
          "-apple-system",
          "BlinkMacSystemFont",
          "SF Pro Text",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "Noto Sans",
          "sans-serif",
        ],
        mono: [
          "Menlo",
          "ui-monospace",
          "SF Mono",
          "Roboto Mono",
          "monospace",
        ],
      },
      borderRadius: {
        "2xl": "1.25rem",
      },
    },
  },
  plugins: [],
};
