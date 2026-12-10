// Bundled product faces (Inter for UI text, JetBrains Mono for code and sample
// values). Imported from JS, not from globals.css: Tailwind inlines CSS
// @imports without rebasing their relative `./files/*.woff2` URLs, so Vite
// never emitted the font files. A JS import lets Vite resolve and bundle them.
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
