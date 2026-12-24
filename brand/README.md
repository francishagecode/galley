# Galley's brand

The mark is a capital G whose crossbar is a pen nib. In the logo it takes the
place of the G in "Galley".

| File             | What                                                |
| ---------------- | --------------------------------------------------- |
| `logo.svg`       | The logo, for light backgrounds                     |
| `logo-light.svg` | The logo, for dark backgrounds                      |
| `mark.svg`       | The G on its own                                    |
| `icon.png`       | The app icon at 1024 pixels                         |
| `banner.webp`    | The logo on the gradient, as at the top of the repo |

The icons the app is packaged with are in [`build/`](../build). Below 64 pixels
they use a simpler G, without the slit in the nib, and at 20 pixels or less one
without the hole. `src/icon.svg` is that small G as the app itself shows it.

## Colours

| Name       | Hex       | Use                                        |
| ---------- | --------- | ------------------------------------------ |
| Midnight   | `#0F1833` | Backgrounds, and text on light backgrounds |
| Navy       | `#14224C` | The lighter blue in the gradient           |
| Ember      | `#F0804F` | The heart of the glow                      |
| Last light | `#FFAE8C` | Buttons, links and headings on Midnight    |
| Paper      | `#EEF1FA` | Text on Midnight, and light backgrounds    |

They make up the Midnight theme in `src/styles.css`.

## Type

- **Gloock** for the name and large headlines
- **Newsreader** for the interface and reading
- **JetBrains Mono** for code

All three are under the SIL Open Font License and are bundled with the app (see
`src/fonts.css`).
