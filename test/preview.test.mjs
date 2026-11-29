import test from 'node:test'
import assert from 'node:assert'
import path from 'node:path'
import { ChunkParser, splitChunks, opensUnclosed, MAX_MERGED_PARAGRAPHS } from '../src/preview/chunks.mjs'
import { LivePreviewModel } from '../src/preview/project.mjs'
import { parseBib } from '../src/preview/bib.mjs'
import { parse } from '@unified-latex/unified-latex-util-parse'

const ROOT = path.resolve('/proj/main.tex')
const doc = body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`

function model(files) {
    const texts = new Map(Object.entries(files).map(([name, text]) => [path.resolve('/proj', name), text]))
    const m = new LivePreviewModel({ readText: f => texts.get(path.resolve(f)), resolveImage: () => ({ src: 'img.png' }) })
    return { m, set: (name, text) => texts.set(path.resolve('/proj', name), text) }
}
const rawHtml = result => result.blocks.map(b => b.html).join('\n')
// structure checks ignore the source anchors placed before every word
const html = result => rawHtml(result).replace(/<span class="lp-a"[^>]*><\/span>/g, '')
/** [line, column, following text] of every source anchor, in document order. */
const anchors = result =>
    [...rawHtml(result).matchAll(/<span class="lp-a" data-rl="(\d+)" data-c="(\d+)"><\/span>([^<]*)/g)].map(m => [
        Number(m[1]),
        Number(m[2]),
        m[3].trim(),
    ])
const text = result =>
    html(result)
        .replace(/<span class="katex-mathml">.*?<\/span>/gs, '')
        .replace(/<[^>]+>/g, '')

test('blank lines split paragraphs; an unclosed environment merges until it closes', () => {
    const lines = ['a', '', '\\begin{itemize}', '\\item x', '', '\\item y', '\\end{itemize}', '', 'b']
    const chunks = splitChunks(lines, 0, lines.length, new ChunkParser())
    assert.deepStrictEqual(
        chunks.map(c => [c.startLine, c.endLine]),
        [
            [0, 0],
            [2, 6],
            [8, 8],
        ],
    )
})

test('an environment left open while typing is capped instead of swallowing the file', () => {
    const lines = ['\\begin{itemize}']
    for (let i = 0; i < MAX_MERGED_PARAGRAPHS + 10; i++) lines.push('', `p${i}`)
    const chunks = splitChunks(lines, 0, lines.length, new ChunkParser())
    assert.ok(chunks.length > 1)
})

test('detects open constructs from the parser output', () => {
    for (const s of ['\\begin{x}', '{\\bf a', '$x', '\\[ x']) assert.ok(opensUnclosed(parse(s)), s)
    for (const s of ['\\begin{x}a\\end{x}', '{a}', '$x$', '\\[x\\]', 'a } b', '\\end{x}']) assert.ok(!opensUnclosed(parse(s)), s)
})

test('editing one paragraph re-parses and re-renders only that block', () => {
    const paragraphs = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} with $x_${i}$.`).join('\n\n')
    const { m, set } = model({ 'main.tex': doc(paragraphs) })
    assert.strictEqual(m.update(ROOT).stats.rendered, 50)
    set('main.tex', doc(paragraphs.replace('Paragraph 20 ', 'Paragraph 20 edited ')))
    const r = m.update(ROOT)
    assert.deepStrictEqual([r.stats.parsed, r.stats.rendered], [1, 1])
    assert.match(text(r), /Paragraph 20 edited/)
})

test('inserting lines above shifts line numbers without re-rendering', () => {
    const { m, set } = model({ 'main.tex': doc('First.\n\nSecond.') })
    m.update(ROOT)
    set('main.tex', doc('\n\n\nFirst.\n\nSecond.'))
    const r = m.update(ROOT)
    assert.strictEqual(r.stats.rendered, 0)
    assert.deepStrictEqual(
        r.blocks.map(b => b.line),
        [5, 7],
    )
})

test('numbers sections, equations, floats; resolves refs, eqrefs, cites, footnotes', () => {
    const { m } = model({
        'main.tex': doc(
            [
                '\\section{Intro}\\label{s:intro}',
                'Text\\footnote{note}.',
                '',
                '\\begin{align} a&=b \\label{e:a}\\\\ c&=d \\nonumber\\\\ e&=f \\label{e:c} \\end{align}',
                '',
                '\\begin{figure}\\caption{Fig}\\label{f:x}\\end{figure}',
                '',
                '\\subsection{Sub}',
                'See \\ref{s:intro}, \\eqref{e:c}, Figure~\\ref{f:x}, \\ref{nope} \\cite{b,a} \\cite{a}.',
            ].join('\n'),
        ),
    })
    const out = text(m.update(ROOT))
    assert.match(out, /1Intro/)
    assert.match(out, /1\.1Sub/)
    assert.match(out, /Figure 1: Fig/)
    assert.match(out, /See 1, \(2\), Figure.1, \?\? \[1, 2\] \[2\]/)
    assert.match(out, /\(1\)/)
    assert.match(out, /1 note/)
})

test('inserting an equation renumbers later references', () => {
    const eq = n => `\\begin{equation} x=${n} \\label{e${n}} \\end{equation}`
    const { m, set } = model({ 'main.tex': doc(`${eq(1)}\n\nSee \\eqref{e1}.`) })
    assert.match(text(m.update(ROOT)), /See \(1\)/)
    set('main.tex', doc(`${eq(0)}\n\n${eq(1)}\n\nSee \\eqref{e1}.`))
    assert.match(text(m.update(ROOT)), /See \(2\)/)
})

test('\\input and \\include splice files in place with their own file and lines', () => {
    const { m } = model({
        'main.tex': doc('Before.\n\n\\input{sec/a}\n\nAfter.'),
        'sec/a.tex': '\\section{A}\n\nInside A.',
    })
    const r = m.update(ROOT)
    assert.deepStrictEqual(
        r.blocks.map(b => [path.basename(b.file), b.line]),
        [
            ['main.tex', 2],
            ['a.tex', 0],
            ['a.tex', 2],
            ['main.tex', 6],
        ],
    )
    assert.strictEqual(r.files.length, 2)
})

test('every word carries its source line and column, across lines and inline math', () => {
    const { m } = model({ 'main.tex': doc('Line one\nline two\n$x$ line three') })
    assert.deepStrictEqual(
        anchors(m.update(ROOT)).filter(a => a[2]),
        [
            [0, 0, 'Line'],
            [0, 5, 'one'],
            [1, 0, 'line'],
            [1, 5, 'two'],
            [2, 4, 'line'],
            [2, 9, 'three'],
        ],
    )
})

test('each \\item, and the text inside \\textbf, maps to its own line and column', () => {
    // the bug report: every click in this list mapped to \begin{itemize}
    const lines = [
        '\\begin{itemize}',
        '    \\item \\textbf{Built a multi-channel messaging backend} in Go',
        '',
        '    \\vspace{-0.6em}',
        '    \\item Delivered \\textbf{real-time, bidirectional messaging over WebSocket} (push, presence, typing) on an event-driven core.',
        '',
        '    \\vspace{-0.6em}',
        '    \\item Same text twice.',
        '    \\item Same text twice.',
        '    \\item Outer item',
        '    \\begin{itemize}\\item Nested child\\end{itemize}',
        '\\end{itemize}',
    ]
    const { m } = model({ 'main.tex': doc(lines.join('\n')) })
    const r = m.update(ROOT)
    // [line, column] of the anchor before a token (a word with its punctuation)
    const at = word =>
        anchors(r)
            .filter(a => a[2].replace(/[.,;:)]+$/, '') === word)
            .map(a => a.slice(0, 2))
    const column = (line, word) => lines[line].indexOf(word)
    assert.deepStrictEqual(at('over'), [[4, column(4, 'over')]])
    assert.deepStrictEqual(at('WebSocket'), [[4, column(4, 'WebSocket')]])
    assert.deepStrictEqual(at('Built'), [[1, column(1, 'Built')]])
    assert.deepStrictEqual(at('presence'), [[4, column(4, 'presence')]])
    assert.deepStrictEqual(at('core'), [[4, column(4, 'core.')]])
    assert.deepStrictEqual(
        at('Same').map(a => a[0]),
        [7, 8],
    )
    assert.deepStrictEqual(
        at('Nested').map(a => a[0]),
        [10],
    )
    // each item's words sit inside its own <li>, never only on the list
    const items = rawHtml(r).split('<li>').slice(1)
    assert.match(items[0], /data-rl="1"[^]*Built/)
    assert.match(items[1], /data-rl="4"[^]*Delivered/)
    assert.doesNotMatch(items[1], /data-rl="1"/)
})

test('anchors stay out of keys, paths and lengths', () => {
    const { m } = model({ 'main.tex': doc('\\href{https://example.com/a}{link} \\label{x} \\vspace{1em} \\ref{x}') })
    const out = rawHtml(m.update(ROOT))
    assert.match(out, /href="https:\/\/example\.com\/a"/)
    assert.doesNotMatch(out, /html-tag/)
})

test('user macros expand; unknown macros and environments are flagged, not dropped', () => {
    const { m } = model({
        'main.tex': `\\documentclass{article}\n\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\hi}[1]{Hello #1}\n\\begin{document}\n\\hi{you} $x\\in\\R$ \\weird{arg}\n\n\\begin{mystery}inside\\end{mystery}\n\\end{document}`,
    })
    const out = html(m.update(ROOT))
    assert.match(out, /Hello you/)
    assert.match(out, /class="lp-unsupported" data-name="weird"/)
    assert.match(out, /class="lp-unsupported-env" data-name="mystery"/)
    assert.doesNotMatch(out, /katex-error/)
})

test('syntax errors while typing stay inside their block', () => {
    const { m } = model({ 'main.tex': doc('Good one.\n\nBroken $x^{ and \\textbf{open\n\nGood two.') })
    const r = m.update(ROOT)
    assert.match(text(r), /Good one\./)
    assert.match(text(r), /Good two\./)
})

test('maketitle, images and references render', () => {
    const { m } = model({
        'main.tex': `\\documentclass{article}\n\\title{My Title}\\author{Me}\n\\begin{document}\n\\maketitle\n\n\\includegraphics[width=0.5\\textwidth]{fig}\n\nCite \\cite{k1}.\n\n\\bibliography{refs}\n\\end{document}`,
        'refs.bib': '@article{k1, author = {A. Author}, title = {On {T}hings}, journal = "J", year = 2020}',
    })
    const out = html(m.update(ROOT))
    assert.match(out, /<h1>My Title<\/h1>/)
    assert.match(out, /<img class="lp-img" src="img.png" style="width:50%"/)
    assert.match(out, /A\. Author\. On Things\. J\. 2020\./)
})

test('tabular rows stay separate (\\\\ is a row break there, a line break elsewhere)', () => {
    const { m } = model({
        'main.tex': doc('\\begin{tabular}{lr}\\toprule\nName & Value \\\\\n\\midrule\nG & 42 \\\\\n\\bottomrule\n\\end{tabular}\n\nA\\\\B'),
    })
    const out = html(m.update(ROOT))
    assert.match(out, /<td>[^]*?G\s*<\/td><td[^>]*>\s*42/)
    assert.strictEqual((out.match(/<tr>/g) ?? []).length >= 2, true)
    assert.match(out, /A<br>/)
})

test('a pending image re-renders its block once found', () => {
    let image = { pending: true }
    const texts = new Map([[ROOT, doc('\\includegraphics{fig}\n\nOther.')]])
    const m = new LivePreviewModel({ readText: f => texts.get(path.resolve(f)), resolveImage: () => image })
    assert.match(html(m.update(ROOT)), /loading image: fig/)
    image = { src: 'found.png' }
    const r = m.update(ROOT)
    assert.strictEqual(r.stats.rendered, 1)
    assert.match(html(r), /src="found.png"/)
})

test('font declarations style the rest of their group', () => {
    const { m } = model({ 'main.tex': doc('a {\\bf bold {\\em both}} plain \\it rest') })
    const out = html(m.update(ROOT))
    assert.match(out, /<span class="lp-bf">bold <span class="lp-em">both<\/span><\/span>/)
    assert.match(out, /plain <span class="lp-it">rest<\/span>/)
    assert.doesNotMatch(out, /lp-unsupported/)
})

test('an unknown list-like environment keeps its title and items', () => {
    const { m } = model({ 'main.tex': doc('\\begin{rSection}{Education}\n\\item First\n\\item Second\n\\end{rSection}') })
    const out = html(m.update(ROOT))
    assert.match(out, /lp-unsupported-env" data-name="rSection"/)
    assert.match(out, /<div class="lp-env-title">Education<\/div>/)
    assert.match(out, /<li>[^]*First[^]*<\/li>[^]*<li>[^]*Second/)
})

test('definition bodies do not count; macro-made sections and footnotes do', () => {
    const { m } = model({
        'main.tex': `\\documentclass{article}\n\\newcommand{\\fn}[1]{\\footnote{#1}}\n\\newcommand{\\me}{\\cite{zzz}}\n\\newcommand{\\sec}[1]{\\section{#1}}\n\\begin{document}\n\\sec{X}\n\n\\sec{Y} real\\fn{one} \\cite{a}\n\\end{document}`,
    })
    const out = text(m.update(ROOT))
    assert.match(out, /1X/)
    assert.match(out, /2Y/)
    assert.match(out, /real1/)
    assert.match(out, /\[1\]/)
})

test('a ref inside math follows renumbering', () => {
    const eq = n => `\\begin{equation} x=${n} \\label{e${n}} \\end{equation}`
    const { m, set } = model({ 'main.tex': doc(`${eq(1)}\n\nsee $y=\\eqref{e1}$`) })
    m.update(ROOT)
    set('main.tex', doc(`${eq(0)}\n\n${eq(1)}\n\nsee $y=\\eqref{e1}$`))
    assert.match(text(m.update(ROOT)), /y=\(2\)/)
})

test('\\tag{A} numbers the equation and its references', () => {
    const { m } = model({ 'main.tex': doc('\\begin{equation} x \\tag{A} \\label{k} \\end{equation}\n\nSee \\eqref{k}.') })
    const out = text(m.update(ROOT))
    assert.match(out, /\(A\)/)
    assert.match(out, /See \(A\)/)
    assert.doesNotMatch(out, /xA/)
})

test('a file input twice renders twice; preamble \\input supplies macros', () => {
    const { m } = model({
        'main.tex': '\\documentclass{article}\n\\input{mac}\n\\begin{document}\n\\input{a}\n\n\\input{a}\n\\end{document}',
        'mac.tex': '\\newcommand{\\foo}{FOO}',
        'a.tex': 'Text \\foo.',
    })
    const r = m.update(ROOT)
    assert.strictEqual((text(r).match(/Text FOO/g) ?? []).length, 2)
    assert.ok(r.files.some(f => f.endsWith('mac.tex')))
})

test('user text cannot hit object prototype keys; unsafe links lose their href', () => {
    const { m } = model({
        'main.tex': doc('\\cite{constructor} \\ref{toString} \\href{javascript:alert(1)}{bad} \\href{https://ok.example}{good}'),
    })
    const out = html(m.update(ROOT))
    assert.match(out, /\[1\]/)
    assert.match(out, /\?\?/)
    assert.doesNotMatch(out, /javascript:/)
    assert.match(out, /href="https:\/\/ok\.example"/)
})

test('a local class: \\newenvironment wrapping a list, parameterless \\def, page from options + geometry', () => {
    const { m } = model({
        'main.tex':
            '\\documentclass{cv}\n\\usepackage[left=0.5in,right=0.5in,top=0.4in]{geometry}\n\\begin{document}\n' +
            '\\begin{sec}{Education}\n\\item[]\n\\vspace{-1em}\n\n\\item {\\bf Degree} \\hfill {2020 -- 2024} \\\\\nGPA \\& more \\hfill {\\em City}\n\\begin{itemize}\\item first\\end{itemize}\n\\end{sec}\n\\end{document}',
        'cv.cls':
            '\\LoadClass[11pt,a4paper]{article}\n\\def\\gap{\\medskip}\n' +
            '\\newenvironment{sec}[1]{\\gap\\MakeUppercase{{\\bf #1}}\\hrule\\begin{list}{}{\\setlength{\\leftmargin}{0em}}}{\\end{list}}',
    })
    const r = m.update(ROOT)
    const out = html(r)
    assert.deepStrictEqual(r.page, { width: 595.3, left: 36, right: 36, top: 28.8, fontPt: 11 })
    assert.ok(r.files.some(f => f.endsWith('cv.cls')))
    assert.match(out, /<span class="lp-upper"><span class="lp-bf">Education<\/span><\/span>/)
    assert.match(out, /<hr class="lp-hrule">/)
    assert.strictEqual((out.match(/class="lp-item"/g) ?? []).length, 1) // the empty \item[] prints nothing
    assert.match(out, /<div class="lp-line">[^]*Degree[^]*class="lp-fill"[^]*2020 – 2024/)
    assert.match(out, /GPA &#x26; more|GPA &amp; more/)
    assert.doesNotMatch(out, /lp-unsupported/)
    // the itemize below the \hfill row is not squeezed into it
    assert.match(out, /City<\/span>(?:(?!lp-line)[^])*?<\/div><ul class="itemize">/)
})

test('paragraph breaks count once; \\vspace and length assignments print nothing', () => {
    // inside one environment (one block), so the breaks are within the block
    const { m } = model({
        'main.tex': doc(
            '\\begin{center}\\begin{itemize}\\itemsep -3pt {}\\item a\\end{itemize}\nOne.\n\n\\vspace{0.4em}\n\nTwo.\\end{center}',
        ),
    })
    const out = html(m.update(ROOT))
    assert.doesNotMatch(out, /-3pt/)
    assert.strictEqual((out.match(/class="lp-par"/g) ?? []).length, 1)
    assert.match(out, /lp-vspace" style="height:0.4em"/)
})

test('resume.cls prints \\name and \\address lines at the top', () => {
    const { m } = model({
        'main.tex':
            '\\documentclass{resume}\n\\name{Jane Doe}\n\\address{City \\\\ Country}\n\\address{mail}\n\\address{Title}\n\\begin{document}\nBody.\n\\end{document}',
    })
    const out = text(m.update(ROOT))
    assert.match(out, /^Jane DoeTitleCity\s*⋄?\s*Country/)
})

test('resume layout: nested two-argument macros, \\par ending an \\hfill row, TeX internals print nothing', () => {
    const { m } = model({
        'resume.cls': '\\def \\addressSep {$\\diamond$}',
        'main.tex': String.raw`\documentclass{resume}
\renewcommand{\addressSep}{\quad\textbar\quad}
\newcommand{\cvrow}[2]{\begingroup\parfillskip=0pt\noindent #1\hfill\mbox{#2}\par\endgroup\nopagebreak}
\newcommand{\cventry}[2]{\cvrow{\textbf{#1}}{#2}}
\address{City \\ Phone}
\begin{document}
\fontsize{10.3}{12}\selectfont\ignorespaces

\cvrow{Engineer}{2020 to 2025}
GPA line

\cventry{Software Engineer, Bank}{May 2025}
\end{document}`,
    })
    const r = m.update(ROOT)
    const out = html(r)
    assert.doesNotMatch(text(r), /\\|10\.3|=0pt/)
    assert.doesNotMatch(out, /lp-unsupported/)
    // each argument lands in its own place: role left, dates right (\mbox), the next line after \par
    assert.match(
        out,
        /<div class="lp-line"><span>\s*Engineer<\/span><span class="lp-fill"><\/span><span><span class="mbox">2020 to 2025<\/span><\/span><\/div>/,
    )
    assert.match(
        out,
        /<b class="textbf">Software Engineer, Bank<\/b><\/span><span class="lp-fill"><\/span><span><span class="mbox">May 2025</,
    )
    assert.match(text(r), /City\s*\|\s*Phone/) // the document's \renewcommand beats the class's \def
    // click-to-source still reaches both arguments of \cvrow
    const words = anchors(r).map(a => a[2])
    assert.ok(words.includes('Engineer') && words.includes('2020'))
})

test('list lengths, a bare tabular, \\parskip and urlcolor are laid out as in the PDF', () => {
    const { m } = model({
        'main.tex': String.raw`\documentclass{article}
\hypersetup{urlcolor=blue}
\hypersetup{colorlinks=true,urlcolor=black}
\setlength{\parskip}{2pt}
\begin{document}
\begin{list}{\textbullet}{\setlength{\leftmargin}{1.3em}\setlength{\labelwidth}{0.8em}\setlength{\labelsep}{0.5em}\setlength{\itemsep}{3pt}\setlength{\topsep}{3pt}}
\item one
\item two
\end{list}
\begin{tabular}{@{}ll@{}}
a & b\\
\end{tabular}
\begin{tabular}{lr}\hline
c & d\\
\end{tabular}
\end{document}`,
    })
    const r = m.update(ROOT)
    const out = html(r)
    // padding, not margin: TeX adds \topsep to \parskip, a margin would collapse with it
    assert.match(out, /<div class="lp-list" style="padding:0\.3em 0">/)
    assert.match(out, /<div class="lp-item" style="padding-left:1\.3em;margin:0em 0 0">/)
    assert.match(out, /<div class="lp-item" style="padding-left:1\.3em;margin:0\.3em 0 0">/)
    assert.match(out, /class="lp-label" style="display:inline-block;width:0\.8em;margin-left:-1\.3em;margin-right:0\.5em;/)
    assert.match(out, /<div class="lp-tabular lp-flush-left lp-flush-right"><table class="tabular/)
    assert.match(out, /<div class="lp-tabular lp-ruled"><table class="tabular/)
    assert.ok(Math.abs(r.page.parskip - 2 * (72 / 72.27)) < 1e-9)
    assert.strictEqual(r.page.urlColor, 'black') // the later \hypersetup wins
})

test('\\parskip goes where the next paragraph starts, after the rule under a heading', () => {
    const { m } = model({ 'main.tex': doc('\\noindent\\textbf{HEAD}\\par\\smallskip\\hrule\\vspace{5pt}\nBody text.') })
    const out = html(m.update(ROOT))
    assert.match(
        out,
        /HEAD<\/b>\s*<div class="lp-vspace"[^>]*><\/div>\s*<hr class="lp-hrule">\s*<div class="lp-vspace"[^>]*><\/div>\s*<div class="lp-par"><\/div>\s*Body/,
    )
})

test('user macro arguments used as a URL or colour carry no source anchors', () => {
    const { m } = model({
        'main.tex': String.raw`\documentclass{article}
\newcommand{\lnk}[2]{\href{#1}{#2}}
\newcommand{\hue}[2]{\textcolor{#1}{#2}}
\begin{document}
\lnk{https://ex.com/a}{click here} \hue{red}{hi}
\end{document}`,
    })
    const r = m.update(ROOT)
    assert.match(rawHtml(r), /href="https:\/\/ex\.com\/a"/)
    assert.doesNotMatch(rawHtml(r), /html-tag/)
    assert.ok(anchors(r).some(a => a[2] === 'click'))
})

test('tabularx renders as a full-width table, keeps \\& spaced, and geometry a4paper sets width', () => {
    const { m } = model({
        'resume.cls': '\\LoadClass[5pt,letterpaper]{article}',
        'main.tex': String.raw`\documentclass{resume}
\usepackage[a4paper,left=0.7in,right=0.7in]{geometry}
\begin{document}
\noindent\begin{tabularx}{\linewidth}{@{}lX@{}}
\textbf{Course:} & Statistics \& Random Processes\\
\end{tabularx}
\end{document}`,
    })
    const r = m.update(ROOT)
    const out = html(r)
    assert.match(out, /<div class="lp-tabular lp-table-full lp-table-fit-first lp-flush-left lp-flush-right"><table class="tabular">/)
    assert.match(out, /<td><b class="textbf">Course:<\/b> <\/td><td> Statistics <span>&#x26;<\/span> Random Processes<\/td>/)
    assert.doesNotMatch(out, /@lX@|linewidth/)
    assert.strictEqual(r.page.width, 595.3)
})

test('a top-level \\fontsize{size}{skip}\\selectfont in the body sets the page font size and line height', () => {
    const { m, set } = model({
        'main.tex': doc(String.raw`\fontsize{10}{11.8}\selectfont

Text.`),
    })
    const page = m.update(ROOT).page
    assert.strictEqual(page.fontPt, 10)
    assert.strictEqual(page.lineHeight, 1.18)
    // inside a group it is local: the page keeps the class defaults
    set('main.tex', doc(String.raw`{\fontsize{14pt}{18pt}\selectfont Big} text.`))
    assert.strictEqual(m.update(ROOT).page.lineHeight, undefined)
    // without \selectfont nothing changes
    set('main.tex', doc(String.raw`\fontsize{12}{14} Text.`))
    assert.strictEqual(m.update(ROOT).page.lineHeight, undefined)
})

test('\\uline and \\underline render underlined text', () => {
    const { m } = model({ 'main.tex': doc(String.raw`\textbf{\uline{Data Tooling}:} and \underline{x}`) })
    const r = m.update(ROOT)
    const out = html(r)
    // the source anchor in front of {Data Tooling} survives, for click-to-source
    assert.match(rawHtml(r), /<span class="lp-a"[^>]*><\/span><u class="underline">/)
    assert.match(out, /<u class="underline">Data Tooling<\/u>:/)
    assert.match(out, /<u class="underline">x<\/u>/)
    assert.doesNotMatch(out, /lp-unsupported/)
})

test('parseBib reads braces, quotes, bare values and nested braces', () => {
    const bib = parseBib('@book{k, title = {The {\\TeX}book}, year = 1984, note = "a {b} c"}\n@comment{x}\n@misc{m,author={X}}')
    assert.deepStrictEqual(bib.k, { title: 'The \\TeXbook', year: '1984', note: 'a b c' })
    assert.deepStrictEqual(bib.m, { author: 'X' })
})
