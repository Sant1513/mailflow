# How `../demo.html` is built

`demo.html` is one self-contained file: MailFlow's own compiled stylesheet, the Outfit font, the Masai logo and a set of lucide icons are embedded, so it looks like the app and opens anywhere with no server and no network.

- `src.html` is the page itself (shell, screens, the pure rules for phone cleaning, value building and row checks). All people, numbers, links and the key ending are invented. Edit this file, not `demo.html`.
- `build.mjs` injects the stylesheet, font, logos and icons and writes `../demo.html`. It reads the compiled stylesheet and font from a built copy of the app (`.next/static`, path set at the top of the file) and the logos and icons from this repository. Run it from the repository root: `node docs/whatsapp-sender/demo-src/build.mjs`.
- At the end it prints the class names that the app's stylesheet does not have, so a missing utility class shows up at once (names that are pieces of JavaScript expressions in that list are harmless).

Nothing in these files can send anything: there is no network code.
