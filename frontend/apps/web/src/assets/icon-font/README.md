# Icon font subset

`material-symbols-subset.woff2` is the Material Symbols Outlined font (400, from
`@fontsource/material-symbols-outlined`) cut down to the icons the web app uses: about 15 kB
instead of 325 kB. `icon-names.json` lists those icons.

When you use an icon that is not in `icon-names.json`, regenerate both files (Node 22.18 or newer):

```sh
cd frontend/apps/web
node scripts/icon-font/build-icon-font.ts
```

`iconFont.test.ts` fails until you do. The script takes every string literal in `src` and
`packages/ui/src` that is an icon name, so spell icon names as literals somewhere (a map, a prop
default, a ternary); a name built at run time, such as a template string, is not found. Names
that only arrive at run time can be added as arguments: `node scripts/icon-font/build-icon-font.ts name_one name_two`.

The script uses only Node's built-in modules (`scripts/icon-font/subset.ts`).

There is no filled state. The source is a static cut (outlined, weight 400) with no variation
axes and no filled glyphs, so `font-variation-settings` changes nothing and the stylesheet sets
none (WX-18); the `filled` prop of `Icon` draws the outlined glyph. Filled icons would need filled
glyphs from another source font in this subset, at the cost of their bytes in the start-up font.

The source package is pinned to an exact version in `package.json`, because `iconFont.test.ts`
rebuilds the subset and compares it byte for byte with the committed file.

Licence: Material Symbols is published by Google under the Apache License 2.0
(`LICENSE-Apache-2.0.txt`); `@fontsource/material-symbols-outlined`, the copy this subset is cut
from, distributes it under the SIL Open Font License 1.1 (`LICENSE-OFL-1.1.txt`). The subset is
a modified copy: unused glyphs and ligatures are removed.
