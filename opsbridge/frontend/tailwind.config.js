/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: {
          base: "var(--bg-base)",
          panel: "var(--bg-panel)",
          elevated: "var(--bg-elevated)",
          muted: "var(--bg-muted)",
        },
        borderc: {
          subtle: "var(--border-subtle)",
          strong: "var(--border-strong)",
        },
        textc: {
          primary: "var(--text-primary)",
          secondary: "var(--text-secondary)",
          muted: "var(--text-muted)",
        },
      },
      fontFamily: {
        display: ["Plus Jakarta Sans", "Inter", "system-ui", "sans-serif"],
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Consolas", "monospace"],
      },
      boxShadow: {
        "noc-card": "var(--shadow-card)",
        "noc-glow-sky": "0 0 24px -6px rgba(56, 189, 248, 0.35)",
        "noc-glow-rose": "0 0 24px -6px rgba(244, 63, 94, 0.40)",
        "noc-glow-emerald": "0 0 24px -6px rgba(16, 185, 129, 0.35)",
        "noc-glow-amber": "0 0 24px -6px rgba(245, 158, 11, 0.35)",
      },
      keyframes: {
        "fade-in-up": {
          "0%": { opacity: "0", transform: "translateY(8px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        "scale-in": {
          "0%": { opacity: "0", transform: "scale(0.97)" },
          "100%": { opacity: "1", transform: "scale(1)" },
        },
        "flow-dash": {
          "0%": { strokeDashoffset: "24" },
          "100%": { strokeDashoffset: "0" },
        },
      },
      animation: {
        "page-in": "fade-in-up 240ms cubic-bezier(0.16, 1, 0.3, 1) both",
        "modal-in": "scale-in 160ms cubic-bezier(0.16, 1, 0.3, 1) both",
        "flow-dash": "flow-dash 1.2s linear infinite",
      },
    },
  },
  plugins: [],
};
