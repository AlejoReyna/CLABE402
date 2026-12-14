module.exports = {
  content: ["./index.html", "./auditoria.html", "./src/**/*.{ts,html}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "-apple-system", "BlinkMacSystemFont", '"SF Pro Display"', "system-ui", "sans-serif"],
        mono: ['"SF Mono"', "SFMono-Regular", "ui-monospace", "Menlo", "Monaco", "Consolas", "monospace"],
        display: ['"Space Grotesk"', "Inter", "sans-serif"],
      },
    },
  },
  plugins: [],
};
