# LaTeX Live Preview

[![CI](https://github.com/yinlin49/latex-sync-follow/actions/workflows/ci.yml/badge.svg)](https://github.com/yinlin49/latex-sync-follow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yinlin49/latex-sync-follow?include_prereleases&sort=semver)](https://github.com/yinlin49/latex-sync-follow/releases)

A VS Code companion to [LaTeX Workshop](https://github.com/James-Yu/LaTeX-Workshop) (tested with 10.20.0):

- **Live Preview tab**: the document is rendered while you type, without building a PDF. A typical edit shows up in about 10 ms. The page is laid out like the PDF: paper size, margins and font size come from the document, and definitions in project-local `.cls`/`.sty` files are applied.
- **Two-way navigation**: moving the cursor in a `.tex` file scrolls the preview and highlights what that source line renders (one `\item`, not the whole list). Clicking or double-clicking a word in the preview jumps to its file, line and column and selects it.
- **Export PDF**: a real LaTeX build (latexmk through LaTeX Workshop), run only when you click the button.

## Install

Requirements:

- VS Code 1.90 or newer.
- [LaTeX Workshop](https://marketplace.visualstudio.com/items?itemName=James-Yu.latex-workshop). VS Code installs it with this extension when it is missing.
- A TeX distribution with `latexmk` (TeX Live or MiKTeX). It is needed for Export PDF only; the preview works without it.

Steps:

1. Install **LaTeX Live Preview** from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=YinLin.latex-sync-follow), or run `code --install-extension YinLin.latex-sync-follow`. VS Code then keeps it up to date.
2. Without the Marketplace: download `latex-sync-follow-<version>.vsix` from the [latest release](https://github.com/yinlin49/latex-sync-follow/releases/latest), optionally check it against the `.sha256` file next to it (`sha256sum -c latex-sync-follow-<version>.vsix.sha256`), and run **Extensions: Install from VSIX…** (or `code --install-extension latex-sync-follow-<version>.vsix`). A VSIX install is not updated automatically.
3. Reload the window.

Recommended settings, with no background PDF builds and the PDF opened in a tab, are in [`latex-settings.json`](latex-settings.json). Copy them into your user settings.

## Use

1. Open the project folder and a `.tex` file. Click **Open Live Preview** (editor title bar) or run `LaTeX: Open Live Preview`.
2. Type: the preview follows. No saving is needed.
3. Click or arrow to a line: the preview scrolls there and highlights it. Click or double-click a word, a formula or an image in the preview: the editor jumps to it (the word is selected, the line flashes).
4. **Export PDF** (preview toolbar or editor title bar) runs LaTeX Workshop's build. Progress and errors appear as usual (Problems panel). Afterwards you can choose **Open PDF**, **Save As…** or **Reveal in Explorer**. The engine is the last recipe used in **LaTeX Workshop: Build with recipe** (`latexmk` for pdflatex, `latexmk (xelatex)` or `latexmk (lualatex)`).
5. Zoom: **Fit** (page width, the default), `−`/`+`, or Ctrl+mouse wheel.
6. `LaTeX: Show Live Preview Latency Stats` prints p50/p95/p99 typing-to-paint latency to the `LaTeX Live Preview` output channel.

## Why a preview instead of a live PDF

Measured with MiKTeX 26.5: one `pdflatex` pass takes 450–500 ms, even for a one-page document or with `-draftmode`. Most of that is process start-up and format loading. A full latexmk build followed by a viewer reload takes 1.5–3 s. A PDF cannot keep up with typing, so the preview renders LaTeX directly instead.

## How the preview works

- **Parser**: [unified-latex](https://github.com/siefkenj/unified-latex) (a PEG LaTeX parser with source positions), converted to HTML. Math is rendered by [KaTeX](https://katex.org).
- **Incremental**: each file is split at blank lines (a blank line ends a TeX paragraph). A chunk that leaves an environment, group or math open is merged with the following ones until it closes. Each chunk is parsed once per distinct text.
- **Block cache**: a block's HTML is cached under its text plus only the numbers it depends on (its counters, the labels it references, its citations, its images, and the macro definitions). Editing one paragraph re-parses and re-renders that paragraph only. Inserting an equation re-renders only the blocks whose numbers change.
- **Webview updates**: the webview receives HTML only for blocks it does not have yet. It replaces just those DOM nodes, so scroll position and zoom are kept. Off-screen blocks skip layout (`content-visibility`).
- **Source mapping**: before every rendered token (a word with its punctuation, a command, a formula, the text of each `\item`, the inside of `\textbf{...}`, titles and captions) the renderer places an empty anchor that carries the token's source line and column, taken from the parser's positions. A click finds the anchor just before the caret (DOM Range API) and adds the characters from the anchor to the caret, which gives the exact source column. Wrapped preview lines do not matter: positions come from the source, not the layout. Keys, paths and lengths (`\label`, `\includegraphics`, `\href` URLs, `\vspace`) get no anchors.
- **Scheduling**: renders start on the next tick after an edit. Only one update is in flight: edits made while the webview is busy collapse into one newest update, and an older render never overwrites a newer one.
- **Supported**:
    - sections (numbered), `\input`/`\include`;
    - inline and display math (`equation`, `align`, `gather`, with numbers, `\label`/`\eqref`);
    - `\newcommand`, `\newenvironment` and parameterless `\def` (also from local `.cls`/`.sty` files);
    - lists, `list` environments, `tabular`, figures and tables with numbered captions;
    - `\includegraphics` (project or TeX-tree images), `\ref`, `\cite` with a reference list from `.bib`, footnotes, `\maketitle`;
    - font commands, declarations and sizes, `\hfill` lines, `\vspace`/`\hspace`, links.
- **Fallbacks**: an unknown macro is shown in orange as `\name{args}`, with a tooltip. An unknown environment gets an "approximate: name" frame. A syntax error while typing stays inside its paragraph. Nothing is silently dropped.

## Limits

- **Preview vs PDF**: no page breaks, and list spacing is approximated. Numbers, references and text match the PDF in the tests.
- **Not rendered**: macros that need TeX internals (for example `\lipsum`, or `\@`-commands of a class) are flagged, not executed.
- **Citations** are numbered in order of first citation (like `unsrt`), not sorted (like `plain`).
- **Images**: PDF/EPS graphics show as a placeholder (they appear in the exported PDF).
- **Mapping granularity**: a source column inside a token. Inside a formula or an image, a click maps to where the formula or the image starts. Text that a macro definition produces (`\newcommand` bodies, class headers) maps to where the macro is used, or to the block start.

## Build and test from source

```sh
npm ci
npm run build          # bundle the renderer, copy KaTeX assets
npm run lint           # ESLint
npm run format:check   # Prettier
npm run typecheck      # TypeScript checks the JavaScript (JSDoc)
npm test               # unit and integration tests (node:test)
npm run package        # latex-sync-follow-<version>.vsix
npm run verify:vsix -- latex-sync-follow-<version>.vsix --version <version>
```

`npm run e2e` drives a real VS Code with Playwright and needs a TeX distribution. It checks:

- typing latency;
- edits and transient syntax errors;
- source ↔ preview navigation: double-clicks on words in every `\item`, inside and outside `\textbf`, in nested lists and in identical items, at several zoom levels, checking the line, column and selected word;
- a 2,100-line document;
- memory over repeated typing;
- Export PDF compared with the preview.

Options:

- `E2E_VSIX=latex-sync-follow-<version>.vsix` tests the installed package instead of the source tree.
- `E2E_ONLY=testItemMapping,...` runs some steps only.
- Without a local VS Code install, the suite downloads one. On Linux, run it under `xvfb-run`.

## CI and releases

- **[CI](.github/workflows/ci.yml)** runs on pushes to `main`, on pull requests, and on demand.
    - Lint, formatting, type check, unit tests, build, package and package verification run on Linux, Windows and macOS.
    - Runtime dependencies are audited.
    - The end-to-end suite runs on Linux against the packaged `.vsix`.
- **[Release](.github/workflows/release.yml)** runs on a push to the `release` branch or of a `vX.Y.Z` tag.
    1. It picks the tag: on `release`, the next version (see below); for a pushed tag, it checks that the tag matches `package.json`.
    2. It runs the whole CI on that tag.
    3. It creates a GitHub Release with the tested `.vsix` and its `.sha256`.
    - The notes are the matching `CHANGELOG.md` section plus the commit list.
    - Tags like `v1.2.0-beta.1` become prereleases.
    - An existing release is never replaced.

To release a new version, run `npm run release`. It merges `origin/main` into `release` and pushes it, waits for the Release workflow, then downloads the new `.vsix`, checks its `.sha256` and installs it in your VS Code (reload open windows to load it). `npm run install:release` installs the latest release without releasing. Both need `git`, a signed-in `gh` and `code` on `PATH`. Merging and pushing by hand works too:

```sh
git switch release && git merge main && git push
```

The workflow tags the next patch version (`0.2.0` → `0.2.1` → `0.2.2` …) and releases it. The version bump is committed on the tag only, so `release` and `main` keep the same `package.json` and the merge never conflicts. For a minor or major release, run `npm version minor --no-git-tag-version` (or `major`) on `main` first; that version is released as is. Optionally, move the `## [Unreleased]` notes in `CHANGELOG.md` under a `## [X.Y.Z] - YYYY-MM-DD` heading before merging, for the release notes.

Prereleases are still tagged by hand: `npm version prerelease --preid=beta`, then `git push --follow-tags`.

### Publishing to the Visual Studio Marketplace and Open VSX (optional)

The release workflow publishes to the marketplaces only when you opt in:

1. `"publisher"` in `package.json` is the Marketplace publisher ID (`YinLin`).
2. On the [publisher page](https://marketplace.visualstudio.com/manage), under _Trusted Publishing_, create a policy for this repository, workflow `release.yml` and environment `marketplace`. The workflow then signs in with GitHub's OIDC token: no Marketplace token is stored.
3. For [Open VSX](https://open-vsx.org), add the repository secret `OVSX_PAT` (optional).
4. Add the repository variable `PUBLISH_MARKETPLACE` = `true`.
5. Optionally, add required reviewers to the `marketplace` environment.

Stable tags are then published after the GitHub Release. Prereleases are not published.

## License

[MIT](LICENSE)
