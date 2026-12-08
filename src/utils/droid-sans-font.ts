import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import type { Font } from 'three/addons/loaders/FontLoader.js';

let font: Font | null = null;
let fontLoading: Promise<Font> | null = null;

export function loadDroidSansFont(): Promise<Font> {
  if (font) return Promise.resolve(font);
  if (!fontLoading) {
    const fontUrl = new URL('fonts/droid_sans_regular.typeface.json', document.baseURI).href;
    fontLoading = fetch(fontUrl)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Font request failed with HTTP ${response.status}: ${fontUrl}`);
        }
        return response.json();
      })
      .then((fontData) => {
        font = new FontLoader().parse(fontData);
        return font;
      })
      .catch((error: unknown) => {
        fontLoading = null;
        throw error;
      });
  }
  return fontLoading;
}

export function getDroidSansFont(): Font {
  if (!font) {
    throw new Error('Droid Sans font has not finished loading.');
  }
  return font;
}
