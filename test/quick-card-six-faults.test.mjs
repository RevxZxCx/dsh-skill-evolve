/**
 * Six faults reported from the real panel, one block each.
 *
 * This lives in its own suite rather than in `client.test.mjs` for one reason:
 * `client.test.mjs` is nine thousand lines and a diff that also appends to it
 * reads as one enormous change. The faults are unrelated to each other, so the
 * boundary is real, not cosmetic.
 *
 * Every assertion here fails on the code that shipped the fault. The comments
 * say which behaviour is being pinned, because "the card looks right" is not
 * something a suite can see.
 */
import { readFileSync } from 'node:fs'

let passed = 0
let failed = 0

function check(label, ok, detail) {
  if (ok === true) {
    passed += 1
    return
  }
  failed += 1
  console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

const source = readFileSync(new URL('../packages/ui-evolve/lib/client.js', import.meta.url), 'utf8')

{
  // (1) "none of the shortcuts has a style rule". Twenty-two dsse-quick-*
  // class names were drawn and the stylesheet held no rule for any of them, so
  // the dialog fell back to browser defaults and the icon grid wrapped outside
  // its own left edge.
  const cssStart = source.indexOf('const CSS = ')
  const cssEnd = source.indexOf('let typographyObserver', cssStart)
  check('the stylesheet can be found', cssStart >= 0 && cssEnd > cssStart, `${cssStart}..${cssEnd}`)
  if (cssStart >= 0 && cssEnd > cssStart) {
    const css = source.slice(cssStart, cssEnd)
    // Class names only from JSX: a name mentioned in a comment is not drawn.
    const jsxOnly = source.slice(0, cssStart) + source.slice(cssEnd)
    const drawn = new Set()
    for (const hit of jsxOnly.matchAll(/className:\s*['"`]([^'"`]*)['"`]/g)) {
      for (const name of hit[1].split(/\s+/)) {
        if (name.startsWith('dsse-quick-')) drawn.add(name)
      }
    }
    const names = [...drawn].sort()
    check('the dialog draws its own classes', names.length >= 15, String(names.length))
    // The separator after a class must close its own selector. The earlier form
    // also accepted a comma and then any run of characters, so it certified
    // `.dsse-quick-area` because `.dsse-quick-area,` was actually the start of a
    // group whose next selector was `.dsse-quick-input` -- an unrelated class
    // was reported as styled.
    const unstyled = names.filter((name) => {
      const escaped = name.replace(/-/g, '\\-')
      // The class must be a compound selector of its own somewhere before the
      // rules begin: preceded by a boundary, followed by the end of the
      // selector -- whitespace, a pseudo, an attribute, or the brace. A class
      // that only appears as a member of a group (followed by a comma) names
      // no style of its own, because every declaration lands on the sibling
      // selectors in that group.
      const opener = new RegExp(`(?:^|[},]|\\n\\s*|\\*\\s*)\\s*[.]${escaped}(?=[\\s{[.:])`)
      const hit = opener.exec(css)
      if (hit === null) return true
      // Walk to the end of this compound selector and require that it is not
      // merely a member of a comma-separated group.
      let cursor = hit.index + hit[0].length
      while (cursor < css.length && /[\w.:#\-\[\]="'()]/.test(css[cursor]) === true) cursor += 1
      while (cursor < css.length && /\s/.test(css[cursor]) === true) cursor += 1
      return css[cursor] === ','
    })
    check('and every one of them has a rule', unstyled.length === 0, unstyled.join(','))
    // The two rules whose absence produced the visible fault: the icon grid must
    // be a grid (a wrapping inline list leaves the card's left edge), and a
    // labelled field must stack.
    const icons = /\.dsse-quick-icons\{[^}]*\}/.exec(css)?.[0] ?? ''
    check('the icon grid is a grid', icons.includes('display:grid') && icons.includes('repeat('), icons)
    const field = /\.dsse-quick-field\{[^}]*\}/.exec(css)?.[0] ?? ''
    check('a labelled field stacks its label over its input', field.includes('flex-direction:column'), field)
    const dialog = /\.dsse-quick-dialog\{[^}]*\}/.exec(css)?.[0] ?? ''
    check('the dialog leaves room for the overlay padding', dialog.includes('100vw'), dialog)
  }
}

{
  // (3) An empty card draws a "+" and nothing else. The note cost two rows of a
  // 220px column to say what the cell below it already said.
  const noteRule = /\.dsse-qa\[data-empty="true"\]\s*>\s*\.dsse-qa-empty\s*\{[^}]*display\s*:/.test(source)
  check('nothing reveals a note on an empty card', noteRule === false, 'a data-empty reveal rule is back')
}

{
  // (6) A folded list fades at the bottom, the way the clipped text does. Only
  // the gradient: a "there is more" line would cost the row the fold saved.
  const fade = /\.dsse-qa-fold\[data-folded="true"\]::after\{[^}]*\}/.exec(source)?.[0] ?? ''
  check('a folded card fades its last row', fade.length > 0, 'no fade rule')
  check('the fade is a gradient to the card colour', fade.includes('linear-gradient') && fade.includes('var(--dsw-alias-bg-layer-1'), fade)
  check('and it does not take the pointer', fade.includes('pointer-events:none'), fade)
  check('and the fade carries no text', /content:\s*""/.test(fade), fade)
}

{
  // (4) The collapse used to be written on the card while the stylesheet looked
  // for it on the grid, so the rule never matched and the button did nothing.
  // Both halves are asserted because either one alone still looks right.
  const collapsed = /\.dsse-qa-grid\[data-expanded="false"\]\{[^}]*\}/.exec(source)?.[0] ?? ''
  check('the collapsed rule targets the grid', collapsed.includes('max-height:48px'), collapsed)
  // Anchored on the grid's own opening. The earlier version's `[^}]*` ended at
  // the grid's first `{` and then allowed the attribute anywhere in the next 400
  // characters -- on the wrapper or the inner card -- so it stayed green with the
  // flag moved back off the grid, which is the fault it exists to catch.
  // The attribute names of the element whose className sits at `at`, and only
  // its own: the run of `key: value` lines that starts where the className
  // line is. It stops at the first line that opens a nested value or closes
  // the object, because anything further down belongs to a child (the icon in
  // a button, a cell inside a grid) -- reading past that point is how the
  // earlier version stayed green with the flag moved onto a descendant.
  // Comments and quoted text are stripped so a mention of the flag in prose
  // is not read as the flag itself.
  const LF = String.fromCharCode(10)
  const ownAttrs = (at) => {
    if (at < 0) return ''
    const kept = []
    for (const line of source.slice(at).split(LF)) {
      const code = line.replace(/\/\/.*$/, '')
      const bare = code.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""')
      if (kept.length > 0) {
        if (/[{(]\s*,?\s*$/.test(bare) === true) break
        if (/^\s*\}[,)]?\s*,?\s*$/.test(bare) === true) break
      }
      kept.push(code)
      if (kept.length > 12) break
    }
    return kept.join(LF)
  }
  const gridAttrs = ownAttrs(source.indexOf("className: 'dsse-qa-grid'"))
  const gridHasFlag = gridAttrs.includes("'data-expanded':")
  check('and the grid carries the flag itself', gridHasFlag, 'the grid does not publish data-expanded')
  check('the fold button is hidden when nothing folds', /\.dsse-qa-expand\[data-foldable="false"\]\{display:none\}/.test(source), 'no hide rule')
  const btnAttrs = ownAttrs(source.indexOf("className: 'dsse-icon-btn dsse-qa-expand'"))
  const btnHasFlag = btnAttrs.includes("'data-foldable':")
  check('and it publishes the same flag', btnHasFlag, 'the button does not publish data-foldable')
}

{
  // (2) "this conversation" is what this conversation made, not what it clicked.
  // The client used to read a localStorage list of presses, so a shortcut saved a
  // second earlier was missing from the only filter that should have shown it.
  check('the session filter reads the entry owner', /item\.sessionId\s*===\s*thisSession/.test(source), 'the filter does not compare an owner')
  check('and the press log is gone', source.includes('dsse.quick.used.') === false, 'the press log is still read or written')
}

{
  // (5) Edit mode puts a delete control in every cell's corner.
  check('a cell can carry a delete control', /'data-qa-del':/.test(source), 'no delete control')
  // The reveal rule comes first in the sheet, so match the base rule by name
  // rather than taking the first rule that mentions the class.
  const delRule = /\.dsse-qa-del\{display:none;[^}]*\}/.exec(source)?.[0] ?? ''
  // The corner, not "some corner": a control moved to `left:-5px;bottom:-5px`
  // was still absolute and still carried a `top:`, so the earlier version passed
  // with the button in the wrong corner of the cell.
  check('the control sits in the top-right corner', /[;{]top:-5px;right:-5px[;}]/.test(delRule), delRule)
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
