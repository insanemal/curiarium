export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx,js,jsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--mv-font-sans)"],
        mono: ["var(--mv-font-mono)"],
      },
      // The seven steps of the design system's type scale. This deliberately
      // overrides Tailwind's defaults for xs/sm/lg/xl/2xl.
      fontSize: {
        "2xs": ["11px", { lineHeight: "14px", letterSpacing: "0.02em" }],
        xs: ["12px", { lineHeight: "16px", letterSpacing: "0" }],
        sm: ["13px", { lineHeight: "18px", letterSpacing: "0" }],
        md: ["14px", { lineHeight: "20px", letterSpacing: "0" }],
        lg: ["16px", { lineHeight: "22px", letterSpacing: "-0.01em" }],
        xl: ["20px", { lineHeight: "26px", letterSpacing: "-0.015em" }],
        "2xl": ["24px", { lineHeight: "30px", letterSpacing: "-0.02em" }],
      },
      borderRadius: { sm: "4px", md: "6px", lg: "10px" },
      // ONLY the new role names. Adding `panel`, `panel-soft`, `panel-strong`,
      // `muted`, `subtle`, `foreground` or `accent` here would generate
      // utilities-layer classes that silently beat the same-named `@layer
      // components` rules in index.css, because utilities outrank components.
      colors: {
        "surface-0": "var(--mv-surface-0)",
        "surface-1": "var(--mv-surface-1)",
        "surface-2": "var(--mv-surface-2)",
        "surface-sunken": "var(--mv-surface-sunken)",
        hover: "var(--mv-hover)",
        selected: "var(--mv-selected)",
        border: "var(--mv-border)",
        "border-strong": "var(--mv-border-strong)",
        "border-control": "var(--mv-border-control)",
        fg: "var(--mv-text)",
        "fg-muted": "var(--mv-text-muted)",
        "fg-subtle": "var(--mv-text-subtle)",
        danger: "var(--mv-danger)",
        "danger-soft": "var(--mv-danger-soft)",
        "danger-solid": "var(--mv-danger-solid)",
        "danger-contrast": "var(--mv-danger-contrast)",
        warning: "var(--mv-warning)",
        "warning-soft": "var(--mv-warning-soft)",
        success: "var(--mv-success)",
        "success-soft": "var(--mv-success-soft)",
      },
    },
  },
  plugins: [],
};
