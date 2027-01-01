# Bundled fonts

All UI fonts are served from this folder - no Google Fonts, no runtime CDN, and
no dependency on next-persian-fonts. Each family has a folder with its woff2
faces and a licence file under licenses/.

| id (data-font) | family | weights | licence |
| --- | --- | --- | --- |
| iransans (default) | IRANSans | 300/400/500/700/900 | licenses/IRANSans-LICENSE.txt |
| iranyekan | IRANYekan | 300/400/700 | licenses/IRANYekan-LICENSE.txt |
| vazirmatn | Vazirmatn | 400-800 | licenses/Vazirmatn-OFL.txt |
| sahel | Sahel | 300/400/600/700/900 | licenses/Sahel-LICENSE.txt |
| shabnam | Shabnam | 400/500/700 | licenses/Shabnam-LICENSE.txt |
| estedad | Estedad | 400/500/600/700/900 | licenses/Estedad-OFL.txt |
| gandom | Gandom | 400 | licenses/Gandom-LICENSE.txt |

The chosen family is stored in localStorage.jm_web_font and applied as
html[data-font] before first paint (app/layout.tsx); the CSS variable
--font-app lives in app/fonts.css. The mobile app bundles the TTF faces from
the same sources under apps/mobile/assets/fonts/<family>/.

IRANSans-Bold.ttf and Vazirmatn-Bold.ttf are TTF copies used only by the
OpenGraph card renderers (satori has no Arabic-capable default font).
