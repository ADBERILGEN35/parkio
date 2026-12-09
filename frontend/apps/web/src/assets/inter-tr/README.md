# Inter: Turkish letters outside Latin

Inter's Latin file (`@fontsource-variable/inter`, preloaded) has ı, ç, ö, ü, â, î and û, but
not ğ, Ğ, ş, Ş and İ: those are in the Latin Extended file (85 kB), which is not preloaded.
`inter-tr-wght-normal.woff2` (3 kB, variable weight 100 to 900) holds only those five letters, so
the first paint in Inter is complete for Turkish. `src/styles/index.css` declares it last for the
same family, so it is checked first for U+011E, U+011F, U+0130, U+015E and U+015F.

Vite inlines files under 4 kB into the stylesheet, so this one arrives with the CSS that the entry
HTML already links (no request of its own; both Content-Security-Policies allow `font-src data:`).
Should it grow past that limit, `PRELOADED_FONT` in `vite-plugins/bootAssets.ts` preloads it.

It is cut once from the package's own Latin Extended file; it is not built in CI. To rebuild it
(Python 3.14, fonttools 4.60.1, brotli 1.2.0 in a throw-away virtual environment):

```sh
python -m venv /tmp/fontvenv
/tmp/fontvenv/bin/python -m pip install --only-binary=:all: fonttools==4.60.1 brotli==1.2.0
cd frontend/node_modules/@fontsource-variable/inter/files
/tmp/fontvenv/bin/pyftsubset inter-latin-ext-wght-normal.woff2 \
  --unicodes=U+011E,U+011F,U+0130,U+015E,U+015F --layout-features='*' --flavor=woff2 \
  --output-file=../../../../apps/web/src/assets/inter-tr/inter-tr-wght-normal.woff2
```

The output is byte for byte the same on a second run. `src/fonts-self-hosted.test.ts` fails when
any letter of the Turkish alphabet is missing from the preloaded Inter files.

Licence: SIL Open Font License 1.1 (`LICENSE-OFL-1.1.txt`), copied from the package. The file is
a modified copy (a subset) of Inter by The Inter Project Authors.
